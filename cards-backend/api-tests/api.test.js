// Endpoint-level API tests for auth, events, and reminders.
// MongoDB runs in memory; email delivery is mocked so tests never send real mail.

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-only-secret-that-is-long-enough';
process.env.JWT_EXPIRES_IN = '1h';
process.env.DB_ENCRYPTION_KEY = 'a'.repeat(64);
process.env.FRONTEND_URL = 'http://localhost:5173';

// Make sure no stale override forces an old/system mongod.
delete process.env.MONGOMS_SYSTEM_BINARY;
delete process.env.MONGOMS_VERSION;

jest.mock('../utils/email', () => ({
  sendVerificationEmail: jest.fn().mockResolvedValue({ id: 'mock-verification-email' }),
  sendPasswordResetEmail: jest.fn().mockResolvedValue({ id: 'mock-reset-email' })
}));

jest.mock('../config/push', () => ({
  webPush: {
    sendNotification: jest.fn().mockResolvedValue({})
  },
  publicKey: 'test-public-vapid-key'
}));

const request = require('supertest');
const mongoose = require('mongoose');
const os = require('os');
const { MongoMemoryServer } = require('mongodb-memory-server');
const app = require('../server');
const { User, Event, Reminder } = require('../models');
const { sendVerificationEmail, sendPasswordResetEmail } = require('../utils/email');

jest.setTimeout(60000);

let mongo;

beforeAll(async () => {
  // Optional: set TEST_MONGO_URI to a throwaway DB to skip the in-memory server.
  // WARNING: beforeEach wipes Users, Events and Reminders in that database.
  let uri = process.env.TEST_MONGO_URI;

  if (!uri) {
    mongo = await MongoMemoryServer.create({
      binary: { version: '7.0.14' }
    });
    uri = mongo.getUri();
  }

  // The app may have opened its own connection on import; start clean.
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }

  await mongoose.connect(uri, {
    serverSelectionTimeoutMS: 30000,
    appName: 'tests',
    // MongoDB driver 7.6+ needs Node's native OS adapter when running in Jest.
    runtimeAdapters: { os }
  });
}, 180000);

beforeEach(async () => {
  await Promise.all([
    User.deleteMany({}),
    Event.deleteMany({}),
    Reminder.deleteMany({})
  ]);
  jest.clearAllMocks();
});

afterAll(async () => {
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
}, 60000);

async function createUser({ email = 'student@example.com', verified = true } = {}) {
  const user = new User({
    firstName: 'Test',
    lastName: 'Student',
    email,
    isVerified: verified
  });
  await user.setPassword('Passw0rd!');
  await user.save();
  return user;
}

async function authHeader(email = 'student@example.com') {
  await createUser({ email, verified: true });
  const login = await request(app)
    .post('/api/auth/login')
    .send({ email, password: 'Passw0rd!' });
  expect(login.status).toBe(200);
  return `Bearer ${login.body.token}`;
}

describe('AUTH endpoints', () => {
  test('POST /api/auth/register creates an unverified account and sends verification email', async () => {
    const response = await request(app).post('/api/auth/register').send({
      firstName: 'Test',
      lastName: 'Student',
      email: 'new.student@example.com',
      password: 'Passw0rd!'
    });

    expect(response.status).toBe(201);
    expect(response.body.emailSent).toBe(true);
    expect(response.body).not.toHaveProperty('token');
    expect(sendVerificationEmail).toHaveBeenCalledTimes(1);

    const saved = await User.findOne({ email: 'new.student@example.com' });
    expect(saved).not.toBeNull();
    expect(saved.isVerified).toBe(false);
  });

  test('POST /api/auth/login rejects unverified accounts and accepts verified accounts', async () => {
    await createUser({ email: 'unverified@example.com', verified: false });

    const blocked = await request(app).post('/api/auth/login').send({
      email: 'unverified@example.com',
      password: 'Passw0rd!'
    });
    expect(blocked.status).toBe(403);

    await createUser({ email: 'verified@example.com', verified: true });
    const allowed = await request(app).post('/api/auth/login').send({
      email: 'verified@example.com',
      password: 'Passw0rd!'
    });
    expect(allowed.status).toBe(200);
    expect(allowed.body.token).toEqual(expect.any(String));
    expect(allowed.body.user).not.toHaveProperty('passwordHash');
  });

  test('GET /api/auth/verify/:token verifies the account and rejects token reuse', async () => {
    await request(app).post('/api/auth/register').send({
      firstName: 'Verify',
      lastName: 'Me',
      email: 'verify@example.com',
      password: 'Passw0rd!'
    });
    const token = sendVerificationEmail.mock.calls.at(-1)[1];

    const verified = await request(app).get(`/api/auth/verify/${token}`);
    expect(verified.status).toBe(200);

    const reused = await request(app).get(`/api/auth/verify/${token}`);
    expect(reused.status).toBe(400);

    const login = await request(app).post('/api/auth/login').send({
      email: 'verify@example.com',
      password: 'Passw0rd!'
    });
    expect(login.status).toBe(200);
  });

  test('POST /api/auth/resend-verification returns a generic response and sends a fresh token for unverified users', async () => {
    await createUser({ email: 'resend@example.com', verified: false });

    const response = await request(app)
      .post('/api/auth/resend-verification')
      .send({ email: 'resend@example.com' });

    expect(response.status).toBe(200);
    expect(response.body.message).toMatch(/If an unverified account exists/i);
    expect(sendVerificationEmail).toHaveBeenCalledTimes(1);
  });

  test('POST /api/auth/forgot-password returns a generic response and sends reset email for existing users', async () => {
    await createUser({ email: 'forgot@example.com', verified: true });

    const response = await request(app)
      .post('/api/auth/forgot-password')
      .send({ email: 'forgot@example.com' });

    expect(response.status).toBe(200);
    expect(response.body.message).toMatch(/If an account exists/i);
    expect(sendPasswordResetEmail).toHaveBeenCalledTimes(1);
  });

  test('POST /api/auth/reset-password changes the password and consumes the reset token', async () => {
    await createUser({ email: 'reset@example.com', verified: true });

    await request(app)
      .post('/api/auth/forgot-password')
      .send({ email: 'reset@example.com' });

    const token = sendPasswordResetEmail.mock.calls.at(-1)[1];
    const reset = await request(app)
      .post('/api/auth/reset-password')
      .send({ token, password: 'NewPassw0rd!' });

    expect(reset.status).toBe(200);

    const oldPassword = await request(app).post('/api/auth/login').send({
      email: 'reset@example.com',
      password: 'Passw0rd!'
    });
    expect(oldPassword.status).toBe(401);

    const newPassword = await request(app).post('/api/auth/login').send({
      email: 'reset@example.com',
      password: 'NewPassw0rd!'
    });
    expect(newPassword.status).toBe(200);

    const reused = await request(app)
      .post('/api/auth/reset-password')
      .send({ token, password: 'AnotherPass1!' });
    expect(reused.status).toBe(400);
  });
});

describe('EVENT endpoints', () => {
  let token;
  const eventPayload = {
    title: 'Unit test event',
    start: '2026-12-10T10:00:00.000Z',
    end: '2026-12-10T11:00:00.000Z',
    location: 'Room 101',
    notes: 'Created by automated test',
    color: '#007AFF'
  };

  beforeEach(async () => {
    token = await authHeader();
  });

  test('POST /api/events creates an event', async () => {
    const response = await request(app)
      .post('/api/events')
      .set('Authorization', token)
      .send(eventPayload);

    expect(response.status).toBe(201);
    expect(response.body.event.title).toBe(eventPayload.title);
    expect(response.body.event.userId).toBeDefined();
  });

  test('GET /api/events?from=&to= returns the current user events in range', async () => {
    await request(app).post('/api/events').set('Authorization', token).send(eventPayload);

    const response = await request(app)
      .get('/api/events?from=2026-12-01T00:00:00.000Z&to=2026-12-31T00:00:00.000Z')
      .set('Authorization', token);

    expect(response.status).toBe(200);
    expect(response.body.events).toHaveLength(1);
    expect(response.body.events[0].title).toBe(eventPayload.title);
  });

  test('GET /api/events/:id returns one event', async () => {
    const created = await request(app)
      .post('/api/events').set('Authorization', token).send(eventPayload);
    const id = created.body.event._id;

    const response = await request(app).get(`/api/events/${id}`).set('Authorization', token);
    expect(response.status).toBe(200);
    expect(response.body.event._id).toBe(id);
  });

  test('PUT /api/events/:id updates an event', async () => {
    const created = await request(app)
      .post('/api/events').set('Authorization', token).send(eventPayload);
    const id = created.body.event._id;

    const response = await request(app)
      .put(`/api/events/${id}`)
      .set('Authorization', token)
      .send({ title: 'Updated event title' });

    expect(response.status).toBe(200);
    expect(response.body.event.title).toBe('Updated event title');
  });

  test('DELETE /api/events/:id deletes an event', async () => {
    const created = await request(app)
      .post('/api/events').set('Authorization', token).send(eventPayload);
    const id = created.body.event._id;

    const response = await request(app).delete(`/api/events/${id}`).set('Authorization', token);
    expect(response.status).toBe(200);
    expect(await Event.findById(id)).toBeNull();
  });
});

describe('REMINDER endpoints', () => {
  let token;
  const reminderPayload = {
    title: 'Unit test reminder',
    notes: 'Remember to test',
    dueAt: '2026-12-11T14:00:00.000Z',
    priority: 'high'
  };

  beforeEach(async () => {
    token = await authHeader();
  });

  test('POST /api/reminders creates a reminder', async () => {
    const response = await request(app)
      .post('/api/reminders')
      .set('Authorization', token)
      .send(reminderPayload);

    expect(response.status).toBe(201);
    expect(response.body.title).toBe(reminderPayload.title);
    expect(response.body.priority).toBe('high');
  });

  test('GET /api/reminders lists reminders and supports priority filtering', async () => {
    await request(app).post('/api/reminders').set('Authorization', token).send(reminderPayload);
    await request(app).post('/api/reminders').set('Authorization', token).send({
      title: 'Low priority reminder',
      priority: 'low'
    });

    const response = await request(app)
      .get('/api/reminders?priority=high')
      .set('Authorization', token);

    expect(response.status).toBe(200);
    expect(response.body).toHaveLength(1);
    expect(response.body[0].priority).toBe('high');
  });

  test('GET /api/reminders/:id returns one reminder', async () => {
    const created = await request(app)
      .post('/api/reminders').set('Authorization', token).send(reminderPayload);
    const id = created.body._id;

    const response = await request(app).get(`/api/reminders/${id}`).set('Authorization', token);
    expect(response.status).toBe(200);
    expect(response.body._id).toBe(id);
  });

  test('PUT /api/reminders/:id updates a reminder', async () => {
    const created = await request(app)
      .post('/api/reminders').set('Authorization', token).send(reminderPayload);
    const id = created.body._id;

    const response = await request(app)
      .put(`/api/reminders/${id}`)
      .set('Authorization', token)
      .send({ title: 'Updated reminder', priority: 'medium' });

    expect(response.status).toBe(200);
    expect(response.body.title).toBe('Updated reminder');
    expect(response.body.priority).toBe('medium');
  });

  test('PATCH /api/reminders/:id/complete toggles completion status', async () => {
    const created = await request(app)
      .post('/api/reminders').set('Authorization', token).send(reminderPayload);
    const id = created.body._id;

    const response = await request(app)
      .patch(`/api/reminders/${id}/complete`)
      .set('Authorization', token)
      .send({ completed: true });

    expect(response.status).toBe(200);
    expect(response.body.completed).toBe(true);
  });

  test('DELETE /api/reminders/:id deletes a reminder', async () => {
    const created = await request(app)
      .post('/api/reminders').set('Authorization', token).send(reminderPayload);
    const id = created.body._id;

    const response = await request(app).delete(`/api/reminders/${id}`).set('Authorization', token);
    expect(response.status).toBe(200);
    expect(await Reminder.findById(id)).toBeNull();
  });
});
