import {
  ChangeDetectionStrategy,
  Component,
  OnDestroy,
  PLATFORM_ID,
  afterNextRender,
  computed,
  inject,
  signal,
} from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { FormsModule } from '@angular/forms';

type Priority = 'high' | 'medium' | 'low';
type Status = 'not-started' | 'in-progress' | 'done';
type Filter = 'all' | Status;
type SessionType = 'focus' | 'break';
type Theme = 'dark' | 'light';

interface Task {
  id: string;
  title: string;
  note: string;
  priority: Priority;
  status: Status;
  createdAt: string;
}

interface LegacyTask {
  id: string;
  title: string;
  note: string;
  priority: Priority;
  done: boolean;
  createdAt: string;
}

interface TaskCounts {
  all: number;
  'not-started': number;
  'in-progress': number;
  done: number;
}

interface FilterOption {
  id: Filter;
  label: string;
}

interface PriorityOption {
  value: Priority;
  label: string;
}

interface StatusOption {
  value: Status;
  shortLabel: string;
  icon: string;
}

interface QuickSuggestion {
  label: string;
  priority: Priority;
}

interface TimerPreset {
  focus: number;
  break: number;
  label: string;
}

interface TimerSnapshot {
  focusMinutes: number;
  breakMinutes: number;
  sessionType: SessionType;
  timeLeftSeconds: number;
  completedFocusSessions: number;
  breakRainEnabled: boolean;
}

const STORAGE_KEY = 'personal-daily-board-v1';
const THEME_STORAGE_KEY = 'task-deck-theme-v1';
const TIMER_STORAGE_KEY = 'task-deck-timer-v1';

const PRIORITY_LABELS: Record<Priority, string> = {
  high: 'High',
  medium: 'Medium',
  low: 'Low',
};

const STATUS_LABELS: Record<Status, string> = {
  'not-started': 'Not started',
  'in-progress': 'In progress',
  done: 'Done',
};

const STATUS_ICONS: Record<Status, string> = {
  'not-started': '○',
  'in-progress': '◔',
  done: '✓',
};

const PRIORITY_WEIGHT: Record<Priority, number> = {
  high: 3,
  medium: 2,
  low: 1,
};

const STATUS_WEIGHT: Record<Status, number> = {
  'in-progress': 3,
  'not-started': 2,
  done: 1,
};

@Component({
  selector: 'app-root',
  imports: [FormsModule],
  templateUrl: './app.html',
  styleUrl: './app.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class App implements OnDestroy {
  private readonly platformId = inject(PLATFORM_ID);
  private readonly isBrowser = isPlatformBrowser(this.platformId);
  private readonly dateFormatter = new Intl.DateTimeFormat('en-US', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
  private readonly timeFormatter = new Intl.DateTimeFormat('en-US', {
    hour: 'numeric',
    minute: '2-digit',
  });
  private intervalId: ReturnType<typeof setInterval> | null = null;
  private endAudioTimeoutId: ReturnType<typeof setTimeout> | null = null;
  private startAudio: HTMLAudioElement | null = null;
  private endAudio: HTMLAudioElement | null = null;
  private breakRainAudio: HTMLAudioElement | null = null;

  protected draftTitle = '';
  protected draftNote = '';
  protected draftPriority: Priority = 'medium';

  protected readonly theme = signal<Theme>('dark');
  protected readonly todayLabel = signal('Loading your board');
  protected readonly activeFilter = signal<Filter>('all');
  private readonly taskItems = signal<Task[]>([]);

  protected readonly focusMinutes = signal(50);
  protected readonly breakMinutes = signal(10);
  protected readonly sessionType = signal<SessionType>('focus');
  protected readonly timeLeftSeconds = signal(50 * 60);
  protected readonly timerRunning = signal(false);
  protected readonly completedFocusSessions = signal(0);
  protected readonly breakRainEnabled = signal(false);

  protected readonly filters: FilterOption[] = [
    { id: 'all', label: 'All' },
    { id: 'not-started', label: 'Todo' },
    { id: 'in-progress', label: 'Doing' },
    { id: 'done', label: 'Done' },
  ];

  protected readonly priorityOptions: PriorityOption[] = [
    { value: 'high', label: 'High' },
    { value: 'medium', label: 'Medium' },
    { value: 'low', label: 'Low' },
  ];

  protected readonly statusOptions: StatusOption[] = [
    { value: 'not-started', shortLabel: 'Todo', icon: '○' },
    { value: 'in-progress', shortLabel: 'Doing', icon: '◔' },
    { value: 'done', shortLabel: 'Done', icon: '✓' },
  ];

  protected readonly quickSuggestions: QuickSuggestion[] = [
    { label: 'Review the top 3 priorities', priority: 'high' },
    { label: 'Finish one deep-work block', priority: 'high' },
    { label: 'Reply to key messages', priority: 'medium' },
    { label: 'Reset tomorrow in 10 minutes', priority: 'low' },
  ];

  protected readonly timerPresets: TimerPreset[] = [
    { focus: 50, break: 10, label: '50 / 10' },
    { focus: 75, break: 15, label: '75 / 15' },
    { focus: 90, break: 20, label: '90 / 20' },
  ];

  protected readonly taskCount = computed(() => this.taskItems().length);
  protected readonly counts = computed<TaskCounts>(() => {
    const items = this.taskItems();
    const notStarted = items.filter((task) => task.status === 'not-started').length;
    const inProgress = items.filter((task) => task.status === 'in-progress').length;
    const done = items.filter((task) => task.status === 'done').length;

    return {
      all: items.length,
      'not-started': notStarted,
      'in-progress': inProgress,
      done,
    };
  });
  protected readonly completedCount = computed(() => this.counts().done);
  protected readonly remainingCount = computed(() => this.taskCount() - this.completedCount());
  protected readonly completionRate = computed(() => {
    const total = this.taskCount();
    return total ? Math.round((this.completedCount() / total) * 100) : 0;
  });
  protected readonly orderedTasks = computed(() => this.sortTasks(this.taskItems()));
  protected readonly filteredTasks = computed(() => {
    const filter = this.activeFilter();
    const items = this.orderedTasks();
    return filter === 'all' ? items : items.filter((task) => task.status === filter);
  });
  protected readonly topPriorityTask = computed(
    () => this.orderedTasks().find((task) => task.status !== 'done') ?? null,
  );
  protected readonly focusMessage = computed(() => {
    const total = this.taskCount();
    const remaining = this.remainingCount();
    const doing = this.counts()['in-progress'];

    if (!total) {
      return 'Blank board, ready to load.';
    }

    if (!remaining) {
      return 'Everything is wrapped.';
    }

    if (doing) {
      return `${doing} task${doing > 1 ? 's' : ''} in progress`;
    }

    if (remaining === 1) {
      return 'One task left';
    }

    return `${remaining} tasks still open`;
  });
  protected readonly progressMessage = computed(() => {
    const total = this.taskCount();
    const done = this.completedCount();
    const todo = this.counts()['not-started'];
    const doing = this.counts()['in-progress'];

    if (!total) {
      return 'Add a few real tasks, keep the list tight, and move through the day without noise.';
    }

    if (done === total) {
      return 'Clear the finished work and start the next day with a clean slate.';
    }

    if (!doing) {
      return `You have ${todo} queued item${todo > 1 ? 's' : ''}. Start the next one and keep momentum.`;
    }

    return `${done} done, ${doing} active, ${todo} waiting in the queue.`;
  });

  protected readonly timerLabel = computed(() =>
    this.sessionType() === 'focus' ? 'Focus Session' : 'Break Session',
  );
  protected readonly timerHint = computed(() =>
    this.sessionType() === 'focus'
      ? 'Stay in the zone until the timer closes.'
      : 'Step away for a few minutes and reset your head.',
  );
  protected readonly formattedTimer = computed(() => {
    const totalSeconds = this.timeLeftSeconds();
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  });
  protected readonly timerProgress = computed(() => {
    const total = this.currentSessionMinutes() * 60;
    const elapsed = total - this.timeLeftSeconds();
    return total ? Math.max(0, Math.min(100, Math.round((elapsed / total) * 100))) : 0;
  });

  constructor() {
    if (this.isBrowser) {
      afterNextRender(() => {
        this.todayLabel.set(this.dateFormatter.format(new Date()));
        this.restoreTasks();
        this.restoreTheme();
        this.restoreTimer();
        this.applyTheme();
        this.prepareAudio();
      });
    }
  }

  ngOnDestroy(): void {
    this.clearTimerInterval();
    this.stopEndCue();
    this.stopBreakRain();
  }

  protected setTheme(theme: Theme): void {
    this.theme.set(theme);
    this.applyTheme();
    this.persistTheme();
  }

  protected addTask(): void {
    const title = this.draftTitle.trim();
    const note = this.draftNote.trim();

    if (!title) {
      return;
    }

    this.taskItems.update((items) => [
      this.createTask(title, this.draftPriority, note, 'not-started'),
      ...items,
    ]);
    this.draftTitle = '';
    this.draftNote = '';
    this.draftPriority = 'medium';
    this.activeFilter.set('all');
    this.persistTasks();
  }

  protected addSuggestion(label: string, priority: Priority): void {
    this.taskItems.update((items) => [
      this.createTask(label, priority, '', 'not-started'),
      ...items,
    ]);
    this.activeFilter.set('all');
    this.persistTasks();
  }

  protected setFilter(filter: Filter): void {
    this.activeFilter.set(filter);
  }

  protected setTaskStatus(id: string, status: Status): void {
    this.taskItems.update((items) =>
      items.map((task) => (task.id === id ? { ...task, status } : task)),
    );
    this.persistTasks();
  }

  protected removeTask(id: string): void {
    this.taskItems.update((items) => items.filter((task) => task.id !== id));
    this.persistTasks();
  }

  protected clearCompleted(): void {
    if (!this.completedCount()) {
      return;
    }

    this.taskItems.update((items) => items.filter((task) => task.status !== 'done'));
    this.activeFilter.set('all');
    this.persistTasks();
  }

  protected countForFilter(filter: Filter): number {
    return this.counts()[filter];
  }

  protected priorityLabel(priority: Priority): string {
    return PRIORITY_LABELS[priority];
  }

  protected statusLabel(status: Status): string {
    return STATUS_LABELS[status];
  }

  protected statusIcon(status: Status): string {
    return STATUS_ICONS[status];
  }

  protected currentPriorityLabel(): string {
    const topTask = this.topPriorityTask();
    return topTask ? this.priorityLabel(topTask.priority) : 'Balanced';
  }

  protected formatTime(timestamp: string): string {
    return this.timeFormatter.format(new Date(timestamp));
  }

  protected setSession(session: SessionType): void {
    this.pauseTimer();
    this.stopEndCue();
    this.sessionType.set(session);
    this.timeLeftSeconds.set(this.sessionMinutes(session) * 60);
    this.persistTimer();
  }

  protected startOrPauseTimer(): void {
    if (this.timerRunning()) {
      this.pauseTimer();
      return;
    }

    if (!this.isBrowser) {
      return;
    }

    this.timerRunning.set(true);
    this.clearTimerInterval();
    this.stopEndCue();
    this.playStartCue();
    this.intervalId = setInterval(() => this.tickTimer(), 1000);
    this.updateBreakSoundscape();
  }

  protected resetTimer(): void {
    this.pauseTimer();
    this.stopEndCue();
    this.timeLeftSeconds.set(this.currentSessionMinutes() * 60);
    this.persistTimer();
  }

  protected skipSession(): void {
    this.pauseTimer();
    this.stopEndCue();
    this.advanceSession();
  }

  protected updateFocusMinutes(value: string): void {
    const minutes = this.coerceMinutes(value, 5, 180, 50);
    this.focusMinutes.set(minutes);

    if (this.sessionType() === 'focus' && !this.timerRunning()) {
      this.timeLeftSeconds.set(minutes * 60);
    }

    this.persistTimer();
  }

  protected updateBreakMinutes(value: string): void {
    const minutes = this.coerceMinutes(value, 1, 60, 10);
    this.breakMinutes.set(minutes);

    if (this.sessionType() === 'break' && !this.timerRunning()) {
      this.timeLeftSeconds.set(minutes * 60);
    }

    this.persistTimer();
  }

  protected applyTimerPreset(focus: number, breakMinutes: number): void {
    this.focusMinutes.set(focus);
    this.breakMinutes.set(breakMinutes);

    if (!this.timerRunning()) {
      this.timeLeftSeconds.set(this.currentSessionMinutes() * 60);
    }

    this.persistTimer();
  }

  protected toggleBreakRain(): void {
    this.breakRainEnabled.update((value) => !value);
    this.updateBreakSoundscape();
    this.persistTimer();
  }

  protected resetCompletedRounds(): void {
    this.completedFocusSessions.set(0);
    this.persistTimer();
  }

  private createTask(
    title: string,
    priority: Priority,
    note = '',
    status: Status,
  ): Task {
    return {
      id: this.createId(),
      title,
      note,
      priority,
      status,
      createdAt: new Date().toISOString(),
    };
  }

  private createId(): string {
    return (
      globalThis.crypto?.randomUUID?.() ??
      `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    );
  }

  private currentSessionMinutes(): number {
    return this.sessionType() === 'focus' ? this.focusMinutes() : this.breakMinutes();
  }

  private sessionMinutes(session: SessionType): number {
    return session === 'focus' ? this.focusMinutes() : this.breakMinutes();
  }

  private tickTimer(): void {
    const nextValue = this.timeLeftSeconds() - 1;

    if (nextValue > 0) {
      this.timeLeftSeconds.set(nextValue);
      this.persistTimer();
      return;
    }

    this.pauseTimer();
    this.playDoneCue();
    this.advanceSession();
  }

  private advanceSession(): void {
    const current = this.sessionType();

    if (current === 'focus') {
      this.completedFocusSessions.update((count) => count + 1);
      this.sessionType.set('break');
      this.timeLeftSeconds.set(this.breakMinutes() * 60);
    } else {
      this.sessionType.set('focus');
      this.timeLeftSeconds.set(this.focusMinutes() * 60);
    }

    this.persistTimer();
  }

  private pauseTimer(): void {
    this.timerRunning.set(false);
    this.clearTimerInterval();
    this.updateBreakSoundscape();
    this.persistTimer();
  }

  private clearTimerInterval(): void {
    if (this.intervalId !== null) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
  }

  private coerceMinutes(
    value: string,
    min: number,
    max: number,
    fallback: number,
  ): number {
    const parsed = Number.parseInt(value, 10);

    if (Number.isNaN(parsed)) {
      return fallback;
    }

    return Math.max(min, Math.min(max, parsed));
  }

  private persistTasks(): void {
    if (!this.isBrowser) {
      return;
    }

    localStorage.setItem(STORAGE_KEY, JSON.stringify(this.taskItems()));
  }

  private persistTheme(): void {
    if (!this.isBrowser) {
      return;
    }

    localStorage.setItem(THEME_STORAGE_KEY, this.theme());
  }

  private persistTimer(): void {
    if (!this.isBrowser) {
      return;
    }

    const snapshot: TimerSnapshot = {
      focusMinutes: this.focusMinutes(),
      breakMinutes: this.breakMinutes(),
      sessionType: this.sessionType(),
      timeLeftSeconds: this.timeLeftSeconds(),
      completedFocusSessions: this.completedFocusSessions(),
      breakRainEnabled: this.breakRainEnabled(),
    };

    localStorage.setItem(TIMER_STORAGE_KEY, JSON.stringify(snapshot));
  }

  private restoreTasks(): void {
    const rawTasks = localStorage.getItem(STORAGE_KEY);

    if (!rawTasks) {
      return;
    }

    try {
      const parsed = JSON.parse(rawTasks);

      if (!Array.isArray(parsed)) {
        localStorage.removeItem(STORAGE_KEY);
        return;
      }

      const tasks = parsed
        .map((value) => this.normalizeStoredTask(value))
        .filter((task): task is Task => task !== null);

      this.taskItems.set(tasks);
    } catch {
      localStorage.removeItem(STORAGE_KEY);
    }
  }

  private restoreTheme(): void {
    const storedTheme = localStorage.getItem(THEME_STORAGE_KEY);

    if (storedTheme === 'dark' || storedTheme === 'light') {
      this.theme.set(storedTheme);
    }
  }

  private restoreTimer(): void {
    const rawTimer = localStorage.getItem(TIMER_STORAGE_KEY);

    if (!rawTimer) {
      return;
    }

    try {
      const parsed = JSON.parse(rawTimer) as Partial<TimerSnapshot>;

      if (
        typeof parsed.focusMinutes !== 'number' ||
        typeof parsed.breakMinutes !== 'number' ||
        typeof parsed.timeLeftSeconds !== 'number' ||
        typeof parsed.completedFocusSessions !== 'number' ||
        (parsed.sessionType !== 'focus' && parsed.sessionType !== 'break')
      ) {
        localStorage.removeItem(TIMER_STORAGE_KEY);
        return;
      }

      this.focusMinutes.set(this.coerceMinutes(String(parsed.focusMinutes), 5, 180, 50));
      this.breakMinutes.set(this.coerceMinutes(String(parsed.breakMinutes), 1, 60, 10));
      this.sessionType.set(parsed.sessionType);
      this.completedFocusSessions.set(Math.max(0, parsed.completedFocusSessions));
      this.breakRainEnabled.set(parsed.breakRainEnabled === true);

      const maxSeconds = this.sessionMinutes(parsed.sessionType) * 60;
      const timeLeft = Math.max(1, Math.min(maxSeconds, parsed.timeLeftSeconds));
      this.timeLeftSeconds.set(timeLeft);
      this.timerRunning.set(false);
    } catch {
      localStorage.removeItem(TIMER_STORAGE_KEY);
    }
  }

  private applyTheme(): void {
    document.documentElement.dataset['theme'] = this.theme();
  }

  private prepareAudio(): void {
    if (!this.isBrowser) {
      return;
    }

    if (navigator.userAgent.includes('jsdom')) {
      return;
    }

    this.startAudio = this.createAudio('audio/timer-start.wav', 0.72, false);
    this.endAudio = this.createAudio('audio/timer-end.ogg', 0.76, false);
    this.breakRainAudio = this.createAudio('audio/break-rain.mp3', 0.48, true);
  }

  private createAudio(src: string, volume: number, loop: boolean): HTMLAudioElement {
    const audio = new Audio(src);
    audio.preload = 'auto';
    audio.volume = volume;
    audio.loop = loop;
    return audio;
  }

  private playAudio(audio: HTMLAudioElement | null): void {
    if (!audio) {
      return;
    }

    audio.pause();
    audio.currentTime = 0;
    void audio.play().catch(() => undefined);
  }

  private playStartCue(): void {
    this.playAudio(this.startAudio);
  }

  private playDoneCue(): void {
    this.stopEndCue();
    this.playAudio(this.endAudio);

    if (!this.endAudio) {
      return;
    }

    this.endAudioTimeoutId = setTimeout(() => this.stopEndCue(), 5000);
  }

  private stopEndCue(): void {
    if (this.endAudioTimeoutId !== null) {
      clearTimeout(this.endAudioTimeoutId);
      this.endAudioTimeoutId = null;
    }

    if (!this.endAudio) {
      return;
    }

    this.endAudio.pause();
    this.endAudio.currentTime = 0;
  }

  private updateBreakSoundscape(): void {
    const shouldPlay =
      this.breakRainEnabled() && this.timerRunning() && this.sessionType() === 'break';

    if (shouldPlay) {
      this.startBreakRain();
      return;
    }

    this.stopBreakRain();
  }

  private startBreakRain(): void {
    if (!this.isBrowser) {
      return;
    }

    if (!this.breakRainAudio) {
      return;
    }

    if (!this.breakRainAudio.paused) {
      return;
    }

    this.breakRainAudio.currentTime = 0;
    void this.breakRainAudio.play().catch(() => undefined);
  }

  private stopBreakRain(): void {
    if (!this.breakRainAudio) {
      return;
    }

    this.breakRainAudio.pause();
    this.breakRainAudio.currentTime = 0;
  }

  private normalizeStoredTask(value: unknown): Task | null {
    if (this.isCurrentTask(value)) {
      const title = value.title.trim();

      if (!title) {
        return null;
      }

      return {
        ...value,
        title,
        note: value.note.trim(),
      };
    }

    if (this.isLegacyTask(value)) {
      const title = value.title.trim();

      if (!title) {
        return null;
      }

      return {
        id: value.id,
        title,
        note: value.note.trim(),
        priority: value.priority,
        status: value.done ? 'done' : 'not-started',
        createdAt: value.createdAt,
      };
    }

    return null;
  }

  private isCurrentTask(value: unknown): value is Task {
    if (typeof value !== 'object' || value === null) {
      return false;
    }

    const candidate = value as Partial<Task>;

    return (
      typeof candidate.id === 'string' &&
      typeof candidate.title === 'string' &&
      typeof candidate.note === 'string' &&
      typeof candidate.createdAt === 'string' &&
      (candidate.priority === 'high' ||
        candidate.priority === 'medium' ||
        candidate.priority === 'low') &&
      (candidate.status === 'not-started' ||
        candidate.status === 'in-progress' ||
        candidate.status === 'done')
    );
  }

  private isLegacyTask(value: unknown): value is LegacyTask {
    if (typeof value !== 'object' || value === null) {
      return false;
    }

    const candidate = value as Partial<LegacyTask>;

    return (
      typeof candidate.id === 'string' &&
      typeof candidate.title === 'string' &&
      typeof candidate.note === 'string' &&
      typeof candidate.createdAt === 'string' &&
      typeof candidate.done === 'boolean' &&
      (candidate.priority === 'high' ||
        candidate.priority === 'medium' ||
        candidate.priority === 'low')
    );
  }

  private sortTasks(items: Task[]): Task[] {
    return [...items].sort(
      (left, right) =>
        STATUS_WEIGHT[right.status] - STATUS_WEIGHT[left.status] ||
        PRIORITY_WEIGHT[right.priority] - PRIORITY_WEIGHT[left.priority] ||
        Date.parse(right.createdAt) - Date.parse(left.createdAt),
    );
  }
}
