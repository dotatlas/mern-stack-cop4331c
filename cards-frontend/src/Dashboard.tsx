import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { apiRequest } from './api';

interface CalendarEvent {
  id: string;
  title: string;
  date: string;
  time?: string;
  category: string;
  notes?: string;
  accent: 'blue' | 'pink' | 'green' | 'purple';
}

interface Reminder {
  id: string;
  text: string;
  date?: string;
  time?: string;
  rawDate?: string;
  rawTime?: string;
  completed: boolean;
  accent: 'blue' | 'pink' | 'green' | 'purple';
}

const accentColors = {
  blue: '#2C3E55',
  pink: '#A85368',
  green: '#355E48',
  purple: '#5E4068',
};

function urlBase64ToUint8Array(base64String: string) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const raw = window.atob((base64String + padding).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from([...raw].map((char) => char.charCodeAt(0)));
}

function toCalendarEvent(event: any): CalendarEvent {
  const start = new Date(event.start);

  const colorToAccent: Record<string, CalendarEvent['accent']> = {
    '#2C3E55': 'blue',
    '#A85368': 'pink',
    '#355E48': 'green',
    '#5E4068': 'purple',
  };

  const date = [
    start.getFullYear(),
    String(start.getMonth() + 1).padStart(2, '0'),
    String(start.getDate()).padStart(2, '0'),
  ].join('-');

  return {
    id: event._id,
    title: event.title,
    date,
    time: event.allDay
      ? undefined
      : start.toLocaleTimeString([], {
          hour: 'numeric',
          minute: '2-digit',
        }),
    category: event.category || 'General',
    notes: event.notes || '',
    accent: colorToAccent[event.color] || 'blue',
  };
}

function toReminder(reminder: any): Reminder {
  const dueDate = reminder.dueAt ? new Date(reminder.dueAt) : null;
  const hasCustomTime =
    dueDate !== null && (dueDate.getHours() !== 12 || dueDate.getMinutes() !== 0);

  return {
    id: reminder._id,
    text: reminder.title,
    date: dueDate
      ? dueDate.toLocaleDateString('en-US', {
          month: 'short',
          day: 'numeric',
          year: 'numeric',
        })
      : undefined,
    time: hasCustomTime
      ? dueDate!.toLocaleTimeString('en-US', {
          hour: 'numeric',
          minute: '2-digit',
        })
      : undefined,
    rawDate: dueDate
      ? [
          dueDate.getFullYear(),
          String(dueDate.getMonth() + 1).padStart(2, '0'),
          String(dueDate.getDate()).padStart(2, '0'),
        ].join('-')
      : '',
    rawTime: hasCustomTime
      ? `${String(dueDate!.getHours()).padStart(2, '0')}:${String(dueDate!.getMinutes()).padStart(2, '0')}`
      : '',
    completed: Boolean(reminder.completed),
    accent: reminder.completed ? 'pink' : 'green',
  };
}

export default function Dashboard() {
  const navigate = useNavigate();

  // User State
  const [userName, setUserName] = useState('');
  const [userInitials, setUserInitials] = useState('U');
  const [notificationsEnabled, setNotificationsEnabled] = useState(false);
  const [notificationBusy, setNotificationBusy] = useState(false);
  const [notificationMessage, setNotificationMessage] = useState('');

  useEffect(() => {
    if (!localStorage.getItem('token')) return;
    apiRequest('/api/push/status')
      .then((status) => setNotificationsEnabled(Boolean(status.enabled)))
      .catch((error) => console.error('Could not load notification status:', error));
  }, []);

  const toggleNotifications = async () => {
    if (!('Notification' in window) || !('serviceWorker' in navigator)) {
      setNotificationMessage('Push notifications are not supported by this browser.');
      return;
    }

    setNotificationBusy(true);
    setNotificationMessage('');
    try {
      const registration = await navigator.serviceWorker.ready;
      let subscription = await registration.pushManager.getSubscription();

      if (notificationsEnabled) {
        if (subscription) {
          await apiRequest('/api/push/unsubscribe', 'DELETE', { endpoint: subscription.endpoint });
          await subscription.unsubscribe();
        }
        setNotificationsEnabled(false);
        setNotificationMessage('Reminder notifications are off.');
        return;
      }

      const permission =
        Notification.permission === 'granted'
          ? 'granted'
          : await Notification.requestPermission();
      if (permission !== 'granted') {
        setNotificationMessage(`Browser notification permission is ${permission}.`);
        return;
      }

      const keyResponse = await apiRequest('/api/push/public-key');
      if (!keyResponse?.publicKey) throw new Error('The notification service is not configured.');
      if (!subscription) {
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(keyResponse.publicKey),
        });
      }

      await apiRequest('/api/push/subscribe', 'POST', subscription.toJSON());
      setNotificationsEnabled(true);
      setNotificationMessage('Reminder notifications are enabled on this device.');
    } catch (error) {
      console.error('Could not update notification subscription:', error);
      setNotificationMessage(
        error instanceof Error ? error.message : 'Could not update notification settings.'
      );
    } finally {
      setNotificationBusy(false);
    }
  };

  useEffect(() => {
    try {
      const storedUser = localStorage.getItem('user');
      if (!storedUser) return;

      const user = JSON.parse(storedUser);
      const firstName = user.firstName || '';
      const lastName = user.lastName || '';
      const fullName = `${firstName} ${lastName}`.trim();

      if (fullName) setUserName(fullName);
      const initials = `${firstName.charAt(0)}${lastName.charAt(0)}`.trim();
      if (initials) setUserInitials(initials.toUpperCase());
    } catch (err) {
      console.error('Could not load user profile:', err);
    }
  }, []);

  // Real-time dynamic date detection
  const now = new Date();
  const TODAY_YEAR = now.getFullYear();
  const TODAY_MONTH = now.getMonth();
  const TODAY_DAY = now.getDate();

  // Calendar view state defaults to the current month & year
  const [currentDate, setCurrentDate] = useState(new Date(TODAY_YEAR, TODAY_MONTH, 1));

  // Load events from MongoDB
  useEffect(() => {
    const loadEvents = async () => {
      if (!localStorage.getItem('token')) {
        navigate('/');
        return;
      }

      try {
        const from = new Date(
          currentDate.getFullYear(),
          currentDate.getMonth(),
          1
        ).toISOString();

        const to = new Date(
          currentDate.getFullYear(),
          currentDate.getMonth() + 1,
          0,
          23,
          59,
          59,
          999
        ).toISOString();

        const data = await apiRequest(
          `/api/events?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`
        );

        setEvents(data.events.map(toCalendarEvent));
      } catch (err) {
        console.error('Could not load events:', err);
      }
    };

    loadEvents();
  }, [navigate, currentDate]);

  // Load reminders from MongoDB
  useEffect(() => {
    const loadReminders = async () => {
      if (!localStorage.getItem('token')) {
        navigate('/');
        return;
      }

      try {
        const data = await apiRequest('/api/reminders');
        setReminders(data.map(toReminder));
      } catch (err) {
        console.error('Could not load reminders:', err);
      }
    };

    loadReminders();
  }, [navigate]);

  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [reminders, setReminders] = useState<Reminder[]>([]);

  // Active form view: 'event' or 'reminder'
  const [panelTab, setPanelTab] = useState<'event' | 'reminder'>('event');

  // Form Inputs - New Event
  const [eventTitle, setEventTitle] = useState('');
  const [eventDate, setEventDate] = useState('');
  const [eventTime, setEventTime] = useState('');
  const [eventCategory, setEventCategory] = useState('Personal');
  const [eventNotes, setEventNotes] = useState('');
  const [eventAccent, setEventAccent] = useState<'blue' | 'pink' | 'green' | 'purple'>('blue');

  // Form Inputs - New Reminder
  const [reminderText, setReminderText] = useState('');
  const [reminderDate, setReminderDate] = useState('');
  const [reminderTime, setReminderTime] = useState('');

  // Modal & Edit State - Events
  const [selectedEvent, setSelectedEvent] = useState<CalendarEvent | null>(null);
  const [showAddEventModal, setShowAddEventModal] = useState(false);
  const [isEditingEvent, setIsEditingEvent] = useState(false);
  const [editEventTitle, setEditEventTitle] = useState('');
  const [editEventDate, setEditEventDate] = useState('');
  const [editEventTime, setEditEventTime] = useState('');
  const [editEventCategory, setEditEventCategory] = useState('Personal');
  const [editEventNotes, setEditEventNotes] = useState('');
  const [editEventAccent, setEditEventAccent] = useState<'blue' | 'pink' | 'green' | 'purple'>('blue');

  // Inline Edit State - Reminders
  const [editingReminderId, setEditingReminderId] = useState<string | null>(null);
  const [editReminderText, setEditReminderText] = useState('');
  const [editReminderDate, setEditReminderDate] = useState('');
  const [editReminderTime, setEditReminderTime] = useState('');

  // Month Math
  const currentMonth = currentDate.getMonth();
  const currentYear = currentDate.getFullYear();
  const daysInMonth = new Date(currentYear, currentMonth + 1, 0).getDate();
  const firstDayOfMonth = new Date(currentYear, currentMonth, 1).getDay();

  const monthNames = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
  ];

  // ─── EVENT HANDLERS ───────────────────────────────────────────────
  const handleDayClick = (dayNum: number) => {
    const formatted = `${currentYear}-${(currentMonth + 1)
      .toString()
      .padStart(2, '0')}-${dayNum.toString().padStart(2, '0')}`;
    setEventDate(formatted);
    setPanelTab('event');
    setShowAddEventModal(true);
  };

  const handleAddEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!eventTitle.trim() || !eventDate) return;

    const start = eventTime.trim()
      ? new Date(`${eventDate} ${eventTime}`)
      : new Date(`${eventDate}T00:00:00`);

    if (Number.isNaN(start.getTime())) {
      alert('Please enter a valid event time.');
      return;
    }

    const allDay = !eventTime.trim();
    const end = new Date(start);
    if (allDay) {
      end.setHours(23, 59, 59, 999);
    } else {
      end.setHours(end.getHours() + 1);
    }

    try {
      const savedEvent = await apiRequest('/api/events', 'POST', {
        title: eventTitle.trim(),
        start: start.toISOString(),
        end: end.toISOString(),
        allDay,
        location: '',
        notes: eventNotes,
        category: eventCategory,
        color: accentColors[eventAccent],
      });

      setEvents((previous) => [...previous, toCalendarEvent(savedEvent.event || savedEvent)]);

      setEventTitle('');
      setEventDate('');
      setEventTime('');
      setEventNotes('');
      setShowAddEventModal(false);
    } catch (err: any) {
      alert(err.message || 'Could not save the event.');
    }
  };

  const openEventModal = (ev: CalendarEvent) => {
    setSelectedEvent(ev);
    setIsEditingEvent(false);
  };

  const closeEventModal = () => {
    setSelectedEvent(null);
    setIsEditingEvent(false);
  };

  const startEditingEvent = (ev: CalendarEvent) => {
    setEditEventTitle(ev.title);
    setEditEventDate(ev.date);
    setEditEventTime(ev.time || '');
    setEditEventCategory(ev.category);
    setEditEventNotes(ev.notes || '');
    setEditEventAccent(ev.accent);
    setIsEditingEvent(true);
  };

  const handleUpdateEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedEvent || !editEventTitle.trim() || !editEventDate) return;

    const start = editEventTime.trim()
      ? new Date(`${editEventDate} ${editEventTime}`)
      : new Date(`${editEventDate}T00:00:00`);

    if (Number.isNaN(start.getTime())) {
      alert('Please enter a valid event time.');
      return;
    }

    const allDay = !editEventTime.trim();
    const end = new Date(start);
    if (allDay) {
      end.setHours(23, 59, 59, 999);
    } else {
      end.setHours(end.getHours() + 1);
    }

    try {
      // Note: Swap 'PUT' to 'PATCH' if your backend routes/events.js uses router.patch
      const updated = await apiRequest(`/api/events/${selectedEvent.id}`, 'PUT', {
        title: editEventTitle.trim(),
        start: start.toISOString(),
        end: end.toISOString(),
        allDay,
        location: '',
        notes: editEventNotes,
        category: editEventCategory,
        color: accentColors[editEventAccent],
      });

      const mapped = toCalendarEvent(updated.event || updated);
      setEvents((previous) =>
        previous.map((item) => (item.id === mapped.id ? mapped : item))
      );
      setSelectedEvent(mapped);
      setIsEditingEvent(false);
    } catch (err: any) {
      alert(err.message || 'Could not update the event.');
    }
  };

  const handleDeleteEvent = async (id: string) => {
    if (!window.confirm('Delete this event?')) return;
    try {
      await apiRequest(`/api/events/${id}`, 'DELETE');
      setEvents((previous) => previous.filter((item) => item.id !== id));
      closeEventModal();
    } catch (err: any) {
      alert(err.message || 'Could not delete the event.');
    }
  };

  // ─── REMINDER HANDLERS ────────────────────────────────────────────
  const handleAddReminder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reminderText.trim()) return;

    let dueAt: string | null = null;
    if (reminderDate) {
      const dateTime = reminderTime
        ? `${reminderDate}T${reminderTime}:00`
        : `${reminderDate}T12:00:00`;

      const parsedDate = new Date(dateTime);
      if (Number.isNaN(parsedDate.getTime())) {
        alert('Please enter a valid reminder date and time.');
        return;
      }
      dueAt = parsedDate.toISOString();
    }

    try {
      const savedReminder = await apiRequest('/api/reminders', 'POST', {
        title: reminderText.trim(),
        dueAt,
      });

      setReminders((previous) => [toReminder(savedReminder), ...previous]);
      setReminderText('');
      setReminderDate('');
      setReminderTime('');
    } catch (err: any) {
      alert(err.message || 'Could not save the reminder.');
    }
  };

  const toggleReminder = async (id: string) => {
    const reminder = reminders.find((item) => item.id === id);
    if (!reminder) return;

    try {
      const updatedReminder = await apiRequest(
        `/api/reminders/${id}/complete`,
        'PATCH',
        { completed: !reminder.completed }
      );

      setReminders((previous) =>
        previous.map((item) => (item.id === id ? toReminder(updatedReminder) : item))
      );
    } catch (err: any) {
      alert(err.message || 'Could not update the reminder.');
    }
  };

  const startEditingReminder = (r: Reminder) => {
    setEditingReminderId(r.id);
    setEditReminderText(r.text);
    setEditReminderDate(r.rawDate || '');
    setEditReminderTime(r.rawTime || '');
  };

  const handleUpdateReminder = async (e: React.FormEvent, id: string) => {
    e.preventDefault();
    if (!editReminderText.trim()) return;

    let dueAt: string | null = null;
    if (editReminderDate) {
      const dateTime = editReminderTime
        ? `${editReminderDate}T${editReminderTime}:00`
        : `${editReminderDate}T12:00:00`;

      const parsedDate = new Date(dateTime);
      if (Number.isNaN(parsedDate.getTime())) {
        alert('Please enter a valid reminder date and time.');
        return;
      }
      dueAt = parsedDate.toISOString();
    }

    try {
      // Note: Swap 'PUT' to 'PATCH' if your backend routes/reminders.js uses router.patch
      const updated = await apiRequest(`/api/reminders/${id}`, 'PUT', {
        title: editReminderText.trim(),
        dueAt,
      });

      setReminders((previous) =>
        previous.map((item) =>
          item.id === id ? toReminder(updated.reminder || updated) : item
        )
      );
      setEditingReminderId(null);
    } catch (err: any) {
      alert(err.message || 'Could not update the reminder.');
    }
  };

  const handleDeleteReminder = async (id: string) => {
    if (!window.confirm('Delete this reminder?')) return;
    try {
      await apiRequest(`/api/reminders/${id}`, 'DELETE');
      setReminders((previous) => previous.filter((item) => item.id !== id));
      if (editingReminderId === id) setEditingReminderId(null);
    } catch (err: any) {
      alert(err.message || 'Could not delete the reminder.');
    }
  };

  const handleLogout = () => {
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    navigate('/');
  };

  const nextMonth = () => setCurrentDate(new Date(currentYear, currentMonth + 1, 1));
  const prevMonth = () => setCurrentDate(new Date(currentYear, currentMonth - 1, 1));
  const jumpToToday = () => setCurrentDate(new Date(TODAY_YEAR, TODAY_MONTH, 1));

  const getEventsForDay = (dayNum: number) => {
    const formatted = `${currentYear}-${(currentMonth + 1)
      .toString()
      .padStart(2, '0')}-${dayNum.toString().padStart(2, '0')}`;
    return events.filter((e) => e.date === formatted);
  };

  const getAccentStyles = (accent: string) => {
    switch (accent) {
      case 'blue':
        return {
          chip: 'bg-[#2C3E55]/12 border-l-[4px] border-[#2C3E55] text-[#1A293A] hover:bg-[#2C3E55]/20',
          dot: 'bg-[#2C3E55]',
          badge: 'bg-[#2C3E55]/15 text-[#1A293A] border border-[#2C3E55]/30',
          checkbox: 'text-[#2C3E55] border-[#2C3E55]/60 focus:ring-[#2C3E55]',
          swatch: 'bg-[#2C3E55]',
        };
      case 'pink':
        return {
          chip: 'bg-[#A85368]/12 border-l-[4px] border-[#A85368] text-[#591F2E] hover:bg-[#A85368]/20',
          dot: 'bg-[#A85368]',
          badge: 'bg-[#A85368]/15 text-[#591F2E] border border-[#A85368]/30',
          checkbox: 'text-[#A85368] border-[#A85368]/60 focus:ring-[#A85368]',
          swatch: 'bg-[#A85368]',
        };
      case 'purple':
        return {
          chip: 'bg-[#5E4068]/12 border-l-[4px] border-[#5E4068] text-[#351D3D] hover:bg-[#5E4068]/20',
          dot: 'bg-[#5E4068]',
          badge: 'bg-[#5E4068]/15 text-[#351D3D] border border-[#5E4068]/30',
          checkbox: 'text-[#5E4068] border-[#5E4068]/60 focus:ring-[#5E4068]',
          swatch: 'bg-[#5E4068]',
        };
      case 'green':
      default:
        return {
          chip: 'bg-[#355E48]/12 border-l-[4px] border-[#355E48] text-[#183526] hover:bg-[#355E48]/20',
          dot: 'bg-[#355E48]',
          badge: 'bg-[#355E48]/15 text-[#183526] border border-[#355E48]/30',
          checkbox: 'text-[#355E48] border-[#355E48]/60 focus:ring-[#355E48]',
          swatch: 'bg-[#355E48]',
        };
    }
  };

  return (
    <div className="min-h-screen bg-[#F4EDE4] text-[#2C211B] flex flex-col font-sans antialiased selection:bg-[#355E48]/20 selection:text-[#2C211B]">
      {/* ─────────────────────────────────────────────────────────────
          1. TOP NAVIGATION / PROFILE BAR
         ───────────────────────────────────────────────────────────── */}
      <header className="bg-[#FAF5EE] border-b-2 border-[#DFD3C3] px-8 py-5 flex items-center justify-between sticky top-0 z-20 shadow-xs">
        <div className="flex items-center gap-4">
          <div className="w-12 h-12 bg-[#4E2E1E] text-[#FAF5EE] rounded-2xl flex items-center justify-center font-serif font-black text-2xl shadow-sm ring-4 ring-[#4E2E1E]/10">
            C
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="text-2xl font-serif font-black tracking-tight text-[#2C211B] leading-none">
                Calendar
              </span>
              <span className="inline-block w-2.5 h-2.5 rounded-full bg-[#355E48]"></span>
            </div>
            <span className="text-xs font-sans font-bold uppercase tracking-widest text-[#5C4D42] mt-1 block">
              Workspace & Schedule
            </span>
          </div>
        </div>

        <div className="flex items-center gap-4 sm:gap-6 ml-auto">
          <div className="text-right">
            <div className="text-base sm:text-lg font-sans font-semibold text-[#4A3D34] leading-tight">
              Welcome back,{' '}
              <span className="font-serif font-black text-[#4E2E1E] text-xl sm:text-2xl tracking-tight">
                {userName || 'there'}
              </span>
            </div>
            <div className="text-[11px] font-sans font-bold uppercase tracking-wider text-[#264735] flex items-center justify-end gap-1.5 mt-0.5">
              <span className="w-2 h-2 rounded-full bg-[#264735]"></span>
              Active Account
            </div>
          </div>

          <div className="w-12 h-12 rounded-2xl bg-[#ECE1D2] border-2 border-[#CFBEAA] text-[#4E2E1E] flex items-center justify-center font-serif font-black text-lg shadow-2xs">
            {userInitials}
          </div>

          <div className="flex flex-col items-center gap-1">
            <button
              type="button"
              role="switch"
              aria-checked={notificationsEnabled}
              onClick={toggleNotifications}
              disabled={notificationBusy}
              className={`min-h-[44px] text-xs font-sans font-bold border-2 rounded-full px-5 py-2.5 transition cursor-pointer disabled:opacity-60 ${
                notificationsEnabled
                  ? 'bg-[#264735] border-[#264735] text-white'
                  : 'bg-[#FAF5EE] border-[#B8A48E] text-[#4A3D34]'
              }`}
            >
              {notificationBusy
                ? 'Updating…'
                : notificationsEnabled
                  ? 'Notifications On'
                  : 'Enable Notifications'}
            </button>
            {notificationMessage && (
              <span
                role="status"
                className="absolute top-full right-28 mt-1 w-64 text-right text-[11px] text-[#4A3D34]"
              >
                {notificationMessage}
              </span>
            )}
          </div>

          <button
            onClick={handleLogout}
            className="min-h-[44px] text-xs font-sans font-bold uppercase tracking-wider text-[#4A3D34] hover:text-[#2C211B] border-2 border-[#B8A48E] hover:border-[#5C4D42] rounded-full px-5 py-2.5 bg-[#FAF5EE] transition-all shadow-2xs active:scale-95 cursor-pointer"
          >
            Log Out
          </button>
        </div>
      </header>

      {/* ─────────────────────────────────────────────────────────────
          2. MAIN TWO-COLUMN DASHBOARD LAYOUT
         ───────────────────────────────────────────────────────────── */}
      <main className="flex-1 p-6 lg:p-10 grid grid-cols-1 lg:grid-cols-12 gap-8 items-start max-w-[1600px] mx-auto w-full">
        {/* ─── LEFT COLUMN: Panels for Adding Events & Reminders (4 cols) ─── */}
        <aside className="lg:col-span-4 space-y-7">
          {/* Action Card: Tabbed Creation Panel */}
          <div className="bg-[#FAF5EE] rounded-3xl border-2 border-[#DFD3C3] p-7 shadow-sm">
            <div className="flex border-b-2 border-[#DFD3C3] mb-6 gap-2">
              <button
                type="button"
                onClick={() => setPanelTab('event')}
                className={`flex-1 min-h-[44px] pb-3 text-sm font-sans font-extrabold uppercase tracking-wider border-b-[3px] transition-all cursor-pointer ${
                  panelTab === 'event'
                    ? 'border-[#4E2E1E] text-[#4E2E1E]'
                    : 'border-transparent text-[#5C4D42] hover:text-[#2C211B]'
                }`}
              >
                + New Event
              </button>
              <button
                type="button"
                onClick={() => setPanelTab('reminder')}
                className={`flex-1 min-h-[44px] pb-3 text-sm font-sans font-extrabold uppercase tracking-wider border-b-[3px] transition-all cursor-pointer ${
                  panelTab === 'reminder'
                    ? 'border-[#264735] text-[#264735]'
                    : 'border-transparent text-[#5C4D42] hover:text-[#264735]'
                }`}
              >
                + Reminder
              </button>
            </div>

            {/* Sub-form: Add Event */}
            {panelTab === 'event' && (
              <form onSubmit={handleAddEvent} className="space-y-4">
                <div>
                  <label
                    htmlFor="sidebar-event-title"
                    className="block text-xs font-sans font-bold uppercase tracking-wider text-[#4A3D34] mb-1.5"
                  >
                    Event Title
                  </label>
                  <input
                    id="sidebar-event-title"
                    type="text"
                    className="w-full bg-[#FFFFFF] border-2 border-[#B8A48E] rounded-2xl p-3 text-sm font-semibold text-[#2C211B] placeholder-[#6E5E52] focus:border-[#4E2E1E] focus:ring-0 outline-none transition"
                    placeholder="e.g. COP4331 Presentation or Midterm"
                    value={eventTitle}
                    onChange={(e) => setEventTitle(e.target.value)}
                    required
                  />
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label
                      htmlFor="sidebar-event-date"
                      className="block text-xs font-sans font-bold uppercase tracking-wider text-[#4A3D34] mb-1.5"
                    >
                      Date
                    </label>
                    <input
                      id="sidebar-event-date"
                      type="date"
                      className="w-full bg-[#FFFFFF] border-2 border-[#B8A48E] rounded-2xl p-3 text-sm font-semibold text-[#2C211B] focus:border-[#4E2E1E] focus:ring-0 outline-none transition"
                      value={eventDate}
                      onChange={(e) => setEventDate(e.target.value)}
                      required
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="sidebar-event-time"
                      className="block text-xs font-sans font-bold uppercase tracking-wider text-[#4A3D34] mb-1.5"
                    >
                      Time (Optional)
                    </label>
                    <input
                      id="sidebar-event-time"
                      type="text"
                      className="w-full bg-[#FFFFFF] border-2 border-[#B8A48E] rounded-2xl p-3 text-sm font-semibold text-[#2C211B] placeholder-[#6E5E52] focus:border-[#4E2E1E] focus:ring-0 outline-none transition"
                      placeholder="e.g. 2:00 PM"
                      value={eventTime}
                      onChange={(e) => setEventTime(e.target.value)}
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label
                      htmlFor="sidebar-event-category"
                      className="block text-xs font-sans font-bold uppercase tracking-wider text-[#4A3D34] mb-1.5"
                    >
                      Category
                    </label>
                    <select
                      id="sidebar-event-category"
                      className="w-full bg-[#FFFFFF] border-2 border-[#B8A48E] rounded-2xl p-3 text-sm font-bold text-[#2C211B] focus:border-[#4E2E1E] focus:ring-0 outline-none transition"
                      value={eventCategory}
                      onChange={(e) => setEventCategory(e.target.value)}
                    >
                      <option value="Personal">Personal</option>
                      <option value="School">School</option>
                      <option value="Work">Work</option>
                      <option value="Family/Friends">Family/Friends</option>
                      <option value="General">General</option>
                    </select>
                  </div>
                  <div>
                    <span
                      id="sidebar-accent-label"
                      className="block text-xs font-sans font-bold uppercase tracking-wider text-[#4A3D34] mb-1.5"
                    >
                      Accent Color
                    </span>
                    <div
                      role="group"
                      aria-labelledby="sidebar-accent-label"
                      className="grid grid-cols-4 gap-2 pt-0.5"
                    >
                      {[
                        { key: 'blue', label: 'Dark Blue', color: 'bg-[#2C3E55]' },
                        { key: 'pink', label: 'Warm Pink', color: 'bg-[#A85368]' },
                        { key: 'green', label: 'Dark Green', color: 'bg-[#355E48]' },
                        { key: 'purple', label: 'Muted Purple', color: 'bg-[#5E4068]' },
                      ].map((th) => (
                        <button
                          key={th.key}
                          type="button"
                          aria-label={th.label}
                          aria-pressed={eventAccent === th.key}
                          onClick={() => setEventAccent(th.key as any)}
                          className={`h-11 rounded-xl flex items-center justify-center border-2 transition cursor-pointer ${
                            eventAccent === th.key
                              ? 'border-[#2C211B] scale-105 shadow-sm'
                              : 'border-transparent opacity-75 hover:opacity-100'
                          } ${th.color}`}
                          title={th.label}
                        />
                      ))}
                    </div>
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="sidebar-event-notes"
                    className="block text-xs font-sans font-bold uppercase tracking-wider text-[#4A3D34] mb-1.5"
                  >
                    Notes
                  </label>
                  <textarea
                    id="sidebar-event-notes"
                    rows={2}
                    className="w-full bg-[#FFFFFF] border-2 border-[#B8A48E] rounded-2xl p-3 text-sm font-medium text-[#2C211B] placeholder-[#6E5E52] focus:border-[#4E2E1E] focus:ring-0 outline-none transition resize-none"
                    placeholder="Location, agenda, or details..."
                    value={eventNotes}
                    onChange={(e) => setEventNotes(e.target.value)}
                  />
                </div>

                <button
                  type="submit"
                  className="w-full min-h-[48px] bg-[#4E2E1E] hover:bg-[#3D2214] text-[#FAF5EE] font-sans font-bold py-3.5 rounded-2xl text-sm uppercase tracking-wider shadow-sm transition active:scale-[0.98] cursor-pointer"
                >
                  Create Event
                </button>
              </form>
            )}

            {/* Sub-form: Add Reminder */}
            {panelTab === 'reminder' && (
              <form onSubmit={handleAddReminder} className="space-y-4">
                <div>
                  <label
                    htmlFor="sidebar-reminder-text"
                    className="block text-xs font-sans font-bold uppercase tracking-wider text-[#4A3D34] mb-1.5"
                  >
                    Reminder Note
                  </label>
                  <input
                    id="sidebar-reminder-text"
                    type="text"
                    className="w-full bg-[#FFFFFF] border-2 border-[#B8A48E] rounded-2xl p-3 text-sm font-semibold text-[#2C211B] placeholder-[#6E5E52] focus:border-[#264735] focus:ring-0 outline-none transition"
                    placeholder="e.g. Submit project proposal"
                    value={reminderText}
                    onChange={(e) => setReminderText(e.target.value)}
                    required
                  />
                </div>

                <div>
                  <label
                    htmlFor="sidebar-reminder-date"
                    className="block text-xs font-sans font-bold uppercase tracking-wider text-[#4A3D34] mb-1.5"
                  >
                    Due Date (Optional)
                  </label>
                  <input
                    id="sidebar-reminder-date"
                    type="date"
                    className="w-full bg-[#FFFFFF] border-2 border-[#B8A48E] rounded-2xl p-3 text-sm font-semibold text-[#2C211B] focus:border-[#264735] focus:ring-0 outline-none transition"
                    value={reminderDate}
                    onChange={(e) => setReminderDate(e.target.value)}
                  />
                </div>
                <div>
                  <label
                    htmlFor="sidebar-reminder-time"
                    className="block text-xs font-sans font-bold uppercase tracking-wider text-[#4A3D34] mb-1.5"
                  >
                    Due Time (Optional)
                  </label>
                  <input
                    id="sidebar-reminder-time"
                    type="time"
                    className="w-full bg-[#FFFFFF] border-2 border-[#B8A48E] rounded-2xl p-3 text-sm font-semibold text-[#2C211B] focus:border-[#264735] focus:ring-0 outline-none transition disabled:opacity-60"
                    value={reminderTime}
                    onChange={(e) => setReminderTime(e.target.value)}
                    disabled={!reminderDate}
                  />
                  {!reminderDate && (
                    <p className="text-xs text-[#5C4D42] mt-1">
                      Select a due date first to add a time.
                    </p>
                  )}
                </div>

                <button
                  type="submit"
                  className="w-full min-h-[48px] bg-[#264735] hover:bg-[#1D3829] text-[#FAF5EE] font-sans font-bold py-3.5 rounded-full text-sm uppercase tracking-wider shadow-sm transition active:scale-[0.98] cursor-pointer"
                >
                  Save Reminder
                </button>
              </form>
            )}
          </div>

          {/* Reminders / To-Do Checklist Panel */}
          <div className="bg-[#FAF5EE] rounded-3xl border-2 border-[#DFD3C3] p-7 shadow-sm">
            <div className="flex items-center justify-between mb-5">
              <div className="flex items-center gap-2.5">
                <h3 className="text-xl font-serif font-bold text-[#2C211B]">Reminders</h3>
                <span className="w-2 h-2 rounded-full bg-[#264735]"></span>
              </div>
              <span className="text-xs bg-[#355E48]/15 text-[#183526] border border-[#355E48]/30 px-3 py-1 rounded-full font-sans font-bold uppercase tracking-wider">
                {reminders.filter((r) => !r.completed).length} pending
              </span>
            </div>

            <div className="space-y-3">
              {reminders.map((r) => {
                const styles = getAccentStyles(r.accent);
                const isEditingThis = editingReminderId === r.id;

                if (isEditingThis) {
                  return (
                    <form
                      key={r.id}
                      onSubmit={(e) => handleUpdateReminder(e, r.id)}
                      className="p-3.5 rounded-2xl border-2 border-[#264735] bg-[#FFFFFF] space-y-3 shadow-xs"
                    >
                      <label htmlFor={`edit-reminder-text-${r.id}`} className="sr-only">
                        Reminder text
                      </label>
                      <input
                        id={`edit-reminder-text-${r.id}`}
                        type="text"
                        className="w-full bg-[#FAF5EE] border-2 border-[#B8A48E] rounded-xl p-2 text-sm font-semibold text-[#2C211B] focus:border-[#264735] outline-none"
                        value={editReminderText}
                        onChange={(e) => setEditReminderText(e.target.value)}
                        required
                      />
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label htmlFor={`edit-reminder-date-${r.id}`} className="sr-only">
                            Reminder due date
                          </label>
                          <input
                            id={`edit-reminder-date-${r.id}`}
                            type="date"
                            className="w-full bg-[#FAF5EE] border-2 border-[#B8A48E] rounded-xl p-2 text-xs font-semibold text-[#2C211B] focus:border-[#264735] outline-none"
                            value={editReminderDate}
                            onChange={(e) => setEditReminderDate(e.target.value)}
                          />
                        </div>
                        <div>
                          <label htmlFor={`edit-reminder-time-${r.id}`} className="sr-only">
                            Reminder due time
                          </label>
                          <input
                            id={`edit-reminder-time-${r.id}`}
                            type="time"
                            className="w-full bg-[#FAF5EE] border-2 border-[#B8A48E] rounded-xl p-2 text-xs font-semibold text-[#2C211B] focus:border-[#264735] outline-none"
                            value={editReminderTime}
                            onChange={(e) => setEditReminderTime(e.target.value)}
                            disabled={!editReminderDate}
                          />
                        </div>
                      </div>
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setEditingReminderId(null)}
                          className="min-h-[36px] px-3.5 py-1.5 text-xs font-bold uppercase tracking-wider text-[#4A3D34] hover:text-[#2C211B] rounded-full cursor-pointer"
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          className="min-h-[36px] px-4 py-1.5 bg-[#264735] hover:bg-[#1D3829] text-[#FAF5EE] text-xs font-bold uppercase tracking-wider rounded-full cursor-pointer"
                        >
                          Save
                        </button>
                      </div>
                    </form>
                  );
                }

                return (
                  <div
                    key={r.id}
                    onClick={() => toggleReminder(r.id)}
                    className={`flex items-start gap-3.5 p-3.5 rounded-2xl border-2 transition-all cursor-pointer select-none ${
                      r.completed
                        ? 'bg-[#ECE1D2]/50 border-[#CFBEAA]/60 opacity-75'
                        : 'bg-[#FFFFFF] border-[#DFD3C3] hover:border-[#B8A48E] shadow-2xs'
                    }`}
                  >
                    <input
                      type="checkbox"
                      aria-label={`Mark "${r.text}" as ${r.completed ? 'incomplete' : 'complete'}`}
                      checked={r.completed}
                      onChange={() => toggleReminder(r.id)}
                      onClick={(e) => e.stopPropagation()}
                      className={`mt-1 h-5 w-5 rounded border-2 bg-transparent cursor-pointer ${styles.checkbox}`}
                    />
                    <div className="flex-1 min-w-0">
                      <div
                        className={`text-sm font-sans font-bold ${
                          r.completed ? 'line-through text-[#5C4D42]' : 'text-[#2C211B]'
                        }`}
                      >
                        {r.text}
                      </div>
                      {r.date && (
                        <div className="text-xs font-sans font-semibold text-[#5C4D42] mt-0.5 flex items-center gap-1.5">
                          <span className={`inline-block w-2 h-2 rounded-full ${styles.dot}`}></span>
                          {r.date}
                          {r.time && ` • ${r.time}`}
                        </div>
                      )}
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        aria-label={`Edit reminder ${r.text}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          startEditingReminder(r);
                        }}
                        className="min-h-[36px] text-xs font-bold uppercase tracking-wider text-[#4A3D34] hover:text-[#2C211B] px-3 py-1.5 rounded-lg hover:bg-[#ECE1D2] transition cursor-pointer"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        aria-label={`Delete reminder ${r.text}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDeleteReminder(r.id);
                        }}
                        className="min-h-[36px] text-xs font-bold uppercase tracking-wider text-[#7D2E42] hover:text-[#591F2E] px-3 py-1.5 rounded-lg hover:bg-[#A85368]/15 transition cursor-pointer"
                      >
                        Del
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </aside>

        {/* ─── RIGHT COLUMN: The Calendar Grid (8 cols) ─── */}
        <section className="lg:col-span-8 bg-[#FAF5EE] rounded-3xl border-2 border-[#D5C6B3] shadow-md overflow-hidden flex flex-col">
          <div className="p-7 border-b-2 border-[#D5C6B3] flex flex-col sm:flex-row items-center justify-between gap-4 bg-[#F2E8DC]">
            <div>
              <div className="flex items-center gap-3">
                <h2 className="text-2xl sm:text-3xl font-serif font-black tracking-tight text-[#2C211B]">
                  {monthNames[currentMonth]} {currentYear}
                </h2>
                <span className="px-3 py-1 rounded-full text-[11px] font-sans font-black uppercase tracking-wider bg-[#355E48]/15 text-[#183526] border border-[#355E48]/30">
                  Monthly Schedule
                </span>
              </div>
              <p className="text-xs font-sans font-bold uppercase tracking-wider text-[#5C4D42] mt-1.5">
                {events.length} events scheduled
              </p>
            </div>

            <div className="flex items-center gap-3">
              <div className="flex items-center gap-1 bg-[#FFFFFF] border-2 border-[#B8A48E] rounded-full p-1 shadow-xs">
                <button
                  type="button"
                  onClick={prevMonth}
                  aria-label="Previous Month"
                  className="w-10 h-10 flex items-center justify-center hover:bg-[#ECE1D2] text-[#4A3D34] hover:text-[#2C211B] font-black text-base rounded-full transition cursor-pointer"
                  title="Previous Month"
                >
                  &larr;
                </button>
                <button
                  type="button"
                  onClick={jumpToToday}
                  className="min-h-[40px] px-4 py-1 text-xs font-sans font-black uppercase tracking-wider text-[#2C211B] hover:bg-[#4E2E1E] hover:text-[#FAF5EE] rounded-full transition cursor-pointer"
                >
                  Today
                </button>
                <button
                  type="button"
                  onClick={nextMonth}
                  aria-label="Next Month"
                  className="w-10 h-10 flex items-center justify-center hover:bg-[#ECE1D2] text-[#4A3D34] hover:text-[#2C211B] font-black text-base rounded-full transition cursor-pointer"
                  title="Next Month"
                >
                  &rarr;
                </button>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-7 border-b-2 border-[#D5C6B3] bg-[#EAE0D1] text-center">
            {['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map(
              (day) => (
                <div
                  key={day}
                  className="py-3 text-[11px] font-sans font-black text-[#4A3D34] uppercase tracking-wider"
                >
                  <span className="hidden md:inline">{day}</span>
                  <span className="md:hidden">{day.slice(0, 3)}</span>
                </div>
              )
            )}
          </div>

          <div className="grid grid-cols-7 bg-[#D5C6B3] gap-[2px]">
            {Array.from({ length: firstDayOfMonth }).map((_, i) => (
              <div
                key={`empty-pre-${i}`}
                className="bg-[#FAF5EE]/60 min-h-[145px] p-2.5 opacity-40"
              />
            ))}

            {Array.from({ length: daysInMonth }).map((_, i) => {
              const day = i + 1;
              const dayEvents = getEventsForDay(day);
              const isToday =
                currentYear === TODAY_YEAR && currentMonth === TODAY_MONTH && day === TODAY_DAY;

              return (
                <div
                  key={day}
                  onClick={() => handleDayClick(day)}
                  className={`bg-[#FFFFFF] min-h-[145px] p-2.5 flex flex-col justify-between transition hover:bg-[#FAF5EE] cursor-pointer ${
                    isToday ? 'bg-[#FDF9F2] ring-2 ring-[#4E2E1E]/40 shadow-inner' : ''
                  }`}
                >
                  <div className="flex justify-between items-center mb-1.5">
                    {isToday ? (
                      <span className="text-[10px] font-sans font-black uppercase tracking-wider text-[#4E2E1E] bg-[#4E2E1E]/10 px-1.5 py-0.5 rounded-md">
                        Today
                      </span>
                    ) : (
                      <span></span>
                    )}
                    <span
                      className={`text-xs font-sans font-black w-7 h-7 flex items-center justify-center rounded-full transition ${
                        isToday
                          ? 'bg-[#4E2E1E] text-[#FAF5EE] shadow-sm ring-2 ring-[#4E2E1E]/20'
                          : 'text-[#4A3D34]'
                      }`}
                    >
                      {day}
                    </span>
                  </div>

                  <div className="flex-1 space-y-2 overflow-y-auto max-h-[95px]">
                    {dayEvents.map((ev) => {
                      const styles = getAccentStyles(ev.accent);
                      return (
                        <button
                          key={ev.id}
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            openEventModal(ev);
                          }}
                          className={`w-full min-h-[34px] text-left p-2 rounded-xl text-xs font-sans font-bold truncate block shadow-xs transition cursor-pointer ${styles.chip}`}
                        >
                          {ev.time && (
                            <span className="font-semibold opacity-85 mr-1.5">{ev.time}</span>
                          )}
                          {ev.title}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}

            {Array.from({ length: (7 - ((firstDayOfMonth + daysInMonth) % 7)) % 7 }).map((_, i) => (
              <div
                key={`empty-post-${i}`}
                className="bg-[#FAF5EE]/60 min-h-[145px] p-2.5 opacity-40"
              />
            ))}
          </div>
        </section>
      </main>

      {/* ─────────────────────────────────────────────────────────────
          3. EVENT DETAILS & EDIT MODAL
         ───────────────────────────────────────────────────────────── */}
      {selectedEvent && (
        <div
          className="fixed inset-0 bg-[#2C211B]/50 backdrop-blur-xs flex items-center justify-center z-50 p-4"
          onClick={closeEventModal}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="event-details-modal-title"
            className="bg-[#FAF5EE] rounded-3xl shadow-2xl max-w-lg w-full border-2 border-[#CFBEAA] overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-6 border-b-2 border-[#DFD3C3] bg-[#F2E8DC] flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <span
                  className={`w-3 h-3 rounded-full ${
                    getAccentStyles(isEditingEvent ? editEventAccent : selectedEvent.accent).dot
                  }`}
                ></span>
                <h4
                  id="event-details-modal-title"
                  className="text-xl font-serif font-black text-[#2C211B]"
                >
                  {isEditingEvent ? 'Edit Event' : 'Event Details'}
                </h4>
              </div>
              <button
                type="button"
                aria-label="Close modal"
                onClick={closeEventModal}
                className="text-[#4A3D34] hover:text-[#2C211B] w-10 h-10 flex items-center justify-center rounded-full hover:bg-[#ECE1D2] text-xl font-black transition cursor-pointer"
              >
                &times;
              </button>
            </div>

            {isEditingEvent ? (
              <form onSubmit={handleUpdateEvent}>
                <div className="p-7 space-y-4">
                  <div>
                    <label
                      htmlFor="edit-event-title"
                      className="block text-xs font-sans font-bold uppercase tracking-wider text-[#4A3D34] mb-1.5"
                    >
                      Event Title
                    </label>
                    <input
                      id="edit-event-title"
                      type="text"
                      className="w-full bg-[#FFFFFF] border-2 border-[#B8A48E] rounded-2xl p-3 text-sm font-semibold text-[#2C211B] focus:border-[#4E2E1E] outline-none"
                      value={editEventTitle}
                      onChange={(e) => setEditEventTitle(e.target.value)}
                      required
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label
                        htmlFor="edit-event-date"
                        className="block text-xs font-sans font-bold uppercase tracking-wider text-[#4A3D34] mb-1.5"
                      >
                        Date
                      </label>
                      <input
                        id="edit-event-date"
                        type="date"
                        className="w-full bg-[#FFFFFF] border-2 border-[#B8A48E] rounded-2xl p-3 text-sm font-semibold text-[#2C211B] focus:border-[#4E2E1E] outline-none"
                        value={editEventDate}
                        onChange={(e) => setEditEventDate(e.target.value)}
                        required
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="edit-event-time"
                        className="block text-xs font-sans font-bold uppercase tracking-wider text-[#4A3D34] mb-1.5"
                      >
                        Time (Optional)
                      </label>
                      <input
                        id="edit-event-time"
                        type="text"
                        className="w-full bg-[#FFFFFF] border-2 border-[#B8A48E] rounded-2xl p-3 text-sm font-semibold text-[#2C211B] placeholder-[#6E5E52] focus:border-[#4E2E1E] outline-none"
                        placeholder="e.g. 2:00 PM"
                        value={editEventTime}
                        onChange={(e) => setEditEventTime(e.target.value)}
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label
                        htmlFor="edit-event-category"
                        className="block text-xs font-sans font-bold uppercase tracking-wider text-[#4A3D34] mb-1.5"
                      >
                        Category
                      </label>
                      <select
                        id="edit-event-category"
                        className="w-full bg-[#FFFFFF] border-2 border-[#B8A48E] rounded-2xl p-3 text-sm font-bold text-[#2C211B] focus:border-[#4E2E1E] outline-none"
                        value={editEventCategory}
                        onChange={(e) => setEditEventCategory(e.target.value)}
                      >
                        <option value="Personal">Personal</option>
                        <option value="School">School</option>
                        <option value="Work">Work</option>
                        <option value="Family/Friends">Family/Friends</option>
                        <option value="General">General</option>
                      </select>
                    </div>
                    <div>
                      <span
                        id="edit-accent-label"
                        className="block text-xs font-sans font-bold uppercase tracking-wider text-[#4A3D34] mb-1.5"
                      >
                        Accent Color
                      </span>
                      <div
                        role="group"
                        aria-labelledby="edit-accent-label"
                        className="grid grid-cols-4 gap-2 pt-0.5"
                      >
                        {[
                          { key: 'blue', label: 'Dark Blue', color: 'bg-[#2C3E55]' },
                          { key: 'pink', label: 'Warm Pink', color: 'bg-[#A85368]' },
                          { key: 'green', label: 'Dark Green', color: 'bg-[#355E48]' },
                          { key: 'purple', label: 'Muted Purple', color: 'bg-[#5E4068]' },
                        ].map((th) => (
                          <button
                            key={th.key}
                            type="button"
                            aria-label={th.label}
                            aria-pressed={editEventAccent === th.key}
                            onClick={() => setEditEventAccent(th.key as any)}
                            className={`h-11 rounded-xl flex items-center justify-center border-2 transition cursor-pointer ${
                              editEventAccent === th.key
                                ? 'border-[#2C211B] scale-105 shadow-sm'
                                : 'border-transparent opacity-75 hover:opacity-100'
                            } ${th.color}`}
                            title={th.label}
                          />
                        ))}
                      </div>
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="edit-event-notes"
                      className="block text-xs font-sans font-bold uppercase tracking-wider text-[#4A3D34] mb-1.5"
                    >
                      Notes
                    </label>
                    <textarea
                      id="edit-event-notes"
                      rows={3}
                      className="w-full bg-[#FFFFFF] border-2 border-[#B8A48E] rounded-2xl p-3 text-sm font-medium text-[#2C211B] focus:border-[#4E2E1E] outline-none resize-none"
                      value={editEventNotes}
                      onChange={(e) => setEditEventNotes(e.target.value)}
                    />
                  </div>
                </div>

                <div className="p-5 border-t-2 border-[#DFD3C3] bg-[#F2E8DC] flex justify-end gap-3">
                  <button
                    type="button"
                    onClick={() => setIsEditingEvent(false)}
                    className="min-h-[44px] px-5 py-2 bg-[#FAF5EE] border-2 border-[#B8A48E] hover:bg-[#ECE1D2] text-[#4A3D34] font-sans font-black text-xs uppercase tracking-wider rounded-full transition cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="min-h-[44px] px-6 py-2 bg-[#4E2E1E] hover:bg-[#3D2214] text-[#FAF5EE] font-sans font-black text-xs uppercase tracking-wider rounded-full transition cursor-pointer"
                  >
                    Save Changes
                  </button>
                </div>
              </form>
            ) : (
              <>
                <div className="p-7 space-y-5">
                  <div>
                    <span className="text-xs uppercase font-sans font-black tracking-wider text-[#5C4D42] block mb-1">
                      Title
                    </span>
                    <div className="text-2xl font-serif font-black text-[#2C211B]">
                      {selectedEvent.title}
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <span className="text-xs uppercase font-sans font-black tracking-wider text-[#5C4D42] block mb-1">
                        Date & Time
                      </span>
                      <div className="text-sm font-sans font-black text-[#4E2E1E]">
                        {selectedEvent.date}{' '}
                        {selectedEvent.time ? `• ${selectedEvent.time}` : ''}
                      </div>
                    </div>
                    <div>
                      <span className="text-xs uppercase font-sans font-black tracking-wider text-[#5C4D42] block mb-1">
                        Category
                      </span>
                      <span
                        className={`inline-block px-3.5 py-1 rounded-full text-xs font-sans font-black uppercase tracking-wider ${
                          getAccentStyles(selectedEvent.accent).badge
                        }`}
                      >
                        {selectedEvent.category}
                      </span>
                    </div>
                  </div>
                  {selectedEvent.notes && (
                    <div>
                      <span className="text-xs uppercase font-sans font-black tracking-wider text-[#5C4D42] block mb-1">
                        Notes
                      </span>
                      <div className="p-4 bg-[#FFFFFF] rounded-2xl text-sm font-sans font-medium text-[#2C211B] border-2 border-[#DFD3C3] whitespace-pre-wrap leading-relaxed">
                        {selectedEvent.notes}
                      </div>
                    </div>
                  )}
                </div>

                <div className="p-5 border-t-2 border-[#DFD3C3] bg-[#F2E8DC] flex items-center justify-between">
                  <button
                    type="button"
                    onClick={() => handleDeleteEvent(selectedEvent.id)}
                    className="min-h-[44px] px-5 py-2 bg-[#A85368]/15 border-2 border-[#A85368]/40 hover:bg-[#A85368] hover:text-white text-[#591F2E] font-sans font-black text-xs uppercase tracking-wider rounded-full transition cursor-pointer"
                  >
                    Delete
                  </button>
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => startEditingEvent(selectedEvent)}
                      className="min-h-[44px] px-6 py-2 bg-[#4E2E1E] hover:bg-[#3D2214] text-[#FAF5EE] font-sans font-black text-xs uppercase tracking-wider rounded-full transition cursor-pointer"
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={closeEventModal}
                      className="min-h-[44px] px-6 py-2 bg-[#FAF5EE] border-2 border-[#B8A48E] hover:bg-[#ECE1D2] text-[#4E2E1E] font-sans font-black text-xs uppercase tracking-wider rounded-full transition cursor-pointer"
                    >
                      Close
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* ─────────────────────────────────────────────────────────────
          4. ADD EVENT MODAL (OPENED BY CLICKING A CALENDAR DAY)
         ───────────────────────────────────────────────────────────── */}
      {showAddEventModal && (
        <div
          className="fixed inset-0 bg-[#2C211B]/50 backdrop-blur-xs flex items-center justify-center z-50 p-4"
          onClick={() => setShowAddEventModal(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="add-event-modal-title"
            className="bg-[#FAF5EE] rounded-3xl shadow-2xl max-w-lg w-full border-2 border-[#CFBEAA] overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-6 border-b-2 border-[#DFD3C3] bg-[#F2E8DC] flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <span className={`w-3 h-3 rounded-full ${getAccentStyles(eventAccent).dot}`}></span>
                <h4
                  id="add-event-modal-title"
                  className="text-xl font-serif font-black text-[#2C211B]"
                >
                  Add Event
                </h4>
              </div>
              <button
                type="button"
                aria-label="Close modal"
                onClick={() => setShowAddEventModal(false)}
                className="text-[#4A3D34] hover:text-[#2C211B] w-10 h-10 flex items-center justify-center rounded-full hover:bg-[#ECE1D2] text-xl font-black transition cursor-pointer"
              >
                &times;
              </button>
            </div>

            <form onSubmit={handleAddEvent}>
              <div className="p-7 space-y-4">
                <div>
                  <label
                    htmlFor="modal-event-title"
                    className="block text-xs font-sans font-bold uppercase tracking-wider text-[#4A3D34] mb-1.5"
                  >
                    Event Title
                  </label>
                  <input
                    id="modal-event-title"
                    type="text"
                    autoFocus
                    className="w-full bg-[#FFFFFF] border-2 border-[#B8A48E] rounded-2xl p-3 text-sm font-semibold text-[#2C211B] placeholder-[#6E5E52] focus:border-[#4E2E1E] outline-none"
                    placeholder="e.g. COP4331 Presentation or Midterm"
                    value={eventTitle}
                    onChange={(e) => setEventTitle(e.target.value)}
                    required
                  />
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label
                      htmlFor="modal-event-date"
                      className="block text-xs font-sans font-bold uppercase tracking-wider text-[#4A3D34] mb-1.5"
                    >
                      Date
                    </label>
                    <input
                      id="modal-event-date"
                      type="date"
                      className="w-full bg-[#FFFFFF] border-2 border-[#B8A48E] rounded-2xl p-3 text-sm font-semibold text-[#2C211B] focus:border-[#4E2E1E] outline-none"
                      value={eventDate}
                      onChange={(e) => setEventDate(e.target.value)}
                      required
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="modal-event-time"
                      className="block text-xs font-sans font-bold uppercase tracking-wider text-[#4A3D34] mb-1.5"
                    >
                      Time (Optional)
                    </label>
                    <input
                      id="modal-event-time"
                      type="text"
                      className="w-full bg-[#FFFFFF] border-2 border-[#B8A48E] rounded-2xl p-3 text-sm font-semibold text-[#2C211B] placeholder-[#6E5E52] focus:border-[#4E2E1E] outline-none"
                      placeholder="e.g. 2:00 PM"
                      value={eventTime}
                      onChange={(e) => setEventTime(e.target.value)}
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label
                      htmlFor="modal-event-category"
                      className="block text-xs font-sans font-bold uppercase tracking-wider text-[#4A3D34] mb-1.5"
                    >
                      Category
                    </label>
                    <select
                      id="modal-event-category"
                      className="w-full bg-[#FFFFFF] border-2 border-[#B8A48E] rounded-2xl p-3 text-sm font-bold text-[#2C211B] focus:border-[#4E2E1E] outline-none"
                      value={eventCategory}
                      onChange={(e) => setEventCategory(e.target.value)}
                    >
                      <option value="Personal">Personal</option>
                      <option value="School">School</option>
                      <option value="Work">Work</option>
                      <option value="Family/Friends">Family/Friends</option>
                      <option value="General">General</option>
                    </select>
                  </div>
                  <div>
                    <span
                      id="modal-accent-label"
                      className="block text-xs font-sans font-bold uppercase tracking-wider text-[#4A3D34] mb-1.5"
                    >
                      Accent Color
                    </span>
                    <div
                      role="group"
                      aria-labelledby="modal-accent-label"
                      className="grid grid-cols-4 gap-2 pt-0.5"
                    >
                      {[
                        { key: 'blue', label: 'Dark Blue', color: 'bg-[#2C3E55]' },
                        { key: 'pink', label: 'Warm Pink', color: 'bg-[#A85368]' },
                        { key: 'green', label: 'Dark Green', color: 'bg-[#355E48]' },
                        { key: 'purple', label: 'Muted Purple', color: 'bg-[#5E4068]' },
                      ].map((th) => (
                        <button
                          key={th.key}
                          type="button"
                          aria-label={th.label}
                          aria-pressed={eventAccent === th.key}
                          onClick={() => setEventAccent(th.key as any)}
                          className={`h-11 rounded-xl flex items-center justify-center border-2 transition cursor-pointer ${
                            eventAccent === th.key
                              ? 'border-[#2C211B] scale-105 shadow-sm'
                              : 'border-transparent opacity-75 hover:opacity-100'
                          } ${th.color}`}
                          title={th.label}
                        />
                      ))}
                    </div>
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="modal-event-notes"
                    className="block text-xs font-sans font-bold uppercase tracking-wider text-[#4A3D34] mb-1.5"
                  >
                    Notes
                  </label>
                  <textarea
                    id="modal-event-notes"
                    rows={2}
                    className="w-full bg-[#FFFFFF] border-2 border-[#B8A48E] rounded-2xl p-3 text-sm font-medium text-[#2C211B] placeholder-[#6E5E52] focus:border-[#4E2E1E] outline-none resize-none"
                    placeholder="Location, agenda, or details..."
                    value={eventNotes}
                    onChange={(e) => setEventNotes(e.target.value)}
                  />
                </div>
              </div>

              <div className="p-5 border-t-2 border-[#DFD3C3] bg-[#F2E8DC] flex justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setShowAddEventModal(false)}
                  className="min-h-[44px] px-5 py-2 bg-[#FAF5EE] border-2 border-[#B8A48E] hover:bg-[#ECE1D2] text-[#4A3D34] font-sans font-black text-xs uppercase tracking-wider rounded-full transition cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="min-h-[44px] px-6 py-2 bg-[#4E2E1E] hover:bg-[#3D2214] text-[#FAF5EE] font-sans font-black text-xs uppercase tracking-wider rounded-full transition cursor-pointer"
                >
                  Create Event
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}