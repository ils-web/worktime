import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  Clock,
  MapPin,
  Wifi,
  WifiOff,
  AlertCircle,
  CheckCircle2,
  RefreshCw,
  FileText,
  DollarSign,
  Download,
  DownloadCloud,
  Compass,
  Globe,
  Calendar,
  Smartphone,
  Share2,
  ChevronsRight,
  ShieldCheck,
  Lock,
} from 'lucide-react';
import { Modal } from '../../components/ui/Modal';
import { api } from '../../lib/api';
import { changeLanguage } from '../../lib/i18n';
import { getCurrentCoordinates, evaluateWorkerGeofence, GeoLocationResult, GeofenceStatus } from '../../lib/geo';
import {
  enqueueOfflineLog,
  getPendingCount,
  flushOfflineQueue,
  onQueueChange,
  OfflineLogItem,
} from '../../lib/offlineQueue';
import {
  formatIsoToDisplayDate,
  getDayOfWeek,
  getJerusalemParts,
  GlobalMonthlyEvaluation,
  isLeaveEntryType,
} from '@timetracker/shared';

export interface WorkerSite {
  id: string;
  name: string;
  address?: string | null;
  lat: number;
  lng: number;
  radius: number;
}

interface WorkerProfile {
  id: string;
  empId: string;
  name: string;
  position?: string | null;
  companyName: string;
  isMobile: boolean;
  strictGps: boolean;
  multiSiteTransit?: boolean;
  autoCloseShift?: boolean;
  isGlobal?: boolean;
  contractMonthlyHours?: number | null;
  globalMonthlyStatus?: GlobalMonthlyEvaluation | null;
  privacyConsentAt?: string | null;
  geofence?: {
    lat: number;
    lng: number;
    radius: number;
    address?: string | null;
  } | null;
  sites?: WorkerSite[];
  shifts?: any;
}

const PROFILE_CACHE_PREFIX = 'worktime_cached_profile_';
const STATUS_CACHE_PREFIX = 'worktime_cached_status_';
const CONSENT_LOCAL_PREFIX = 'worktime_consent_';
const CONSENT_PENDING_PREFIX = 'worktime_pending_consent_';

function loadCachedProfile(empId?: string): WorkerProfile | null {
  if (!empId) return null;
  try {
    const raw = localStorage.getItem(`${PROFILE_CACHE_PREFIX}${empId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.empId === empId && parsed.name) {
      return parsed as WorkerProfile;
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

function saveCachedProfile(empId: string, prof: WorkerProfile): void {
  try {
    localStorage.setItem(`${PROFILE_CACHE_PREFIX}${empId}`, JSON.stringify(prof));
  } catch {
    // ignore storage errors
  }
}

function loadCachedStatus(empId?: string): WorkerStatus {
  const defaultStatus: WorkerStatus = {
    isOnShift: false,
    lastAction: null,
    lastActionTime: null,
  };
  if (!empId) return defaultStatus;
  try {
    const raw = localStorage.getItem(`${STATUS_CACHE_PREFIX}${empId}`);
    if (!raw) return defaultStatus;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.isOnShift === 'boolean') {
      return parsed as WorkerStatus;
    }
  } catch {
    // ignore storage errors
  }
  return defaultStatus;
}

function saveCachedStatus(empId: string, st: WorkerStatus): void {
  try {
    localStorage.setItem(`${STATUS_CACHE_PREFIX}${empId}`, JSON.stringify(st));
  } catch {
    // ignore storage errors
  }
}

interface WorkerLeaveItem {
  date?: string;
  entryType: 'vacation' | 'sick' | 'training';
  hours: number;
  note?: string | null;
}

interface WorkerStatus {
  isOnShift: boolean;
  lastAction: string | null;
  lastActionTime: string | null;
  activeSiteName?: string | null;
  lastExitedSiteName?: string | null;
  scheduledEndTime?: string | null;
  scheduledShiftType?: string | null;
  autoClosedDueToShiftEnd?: boolean;
  autoClosedDueToStrictGps?: boolean;
  todayLeave?: WorkerLeaveItem | null;
  upcomingLeaves?: Array<WorkerLeaveItem & { date: string }>;
}

interface MonthlyReportSummary {
  totalNet: number;
  totalNight: number;
  totalSaturday: number;
  totalOvertime: number;
  leaveSummary?: {
    vacationDays: number;
    vacationHours: number;
    sickDays: number;
    sickHours: number;
    trainingDays: number;
    trainingHours: number;
  };
}

interface DailyReportRow {
  date: string;
  firstIn?: string;
  lastOut?: string;
  grossHours: number;
  lunchDeducted: number;
  netHours: number;
  nightHours: number;
  saturdayHours: number;
  overtimeHours: number;
  overtime125Hours?: number;
  overtime150Hours?: number;
  isManual?: boolean;
  isCallout?: boolean;
  sessionIndex?: number;
  sessionsCount?: number;
  entryType?: 'shift' | 'vacation' | 'sick' | 'training';
  isPlannedFuture?: boolean;
  notes?: string;
}

interface SlideToConfirmProps {
  label: string;
  hintText: string;
  variant: 'emerald' | 'rose';
  disabled?: boolean;
  isLoading?: boolean;
  onConfirm: () => void;
}

function SlideToConfirm({
  label,
  hintText,
  variant,
  disabled = false,
  isLoading = false,
  onConfirm,
}: SlideToConfirmProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const isDraggingRef = useRef(false);
  const startXRef = useRef(0);
  const startTimeRef = useRef(0);
  const [dragX, setDragX] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const [isNudging, setIsNudging] = useState(false);

  const getMaxDrag = () => {
    const trackWidth = trackRef.current?.clientWidth || 260;
    return Math.max(100, trackWidth - 60);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (disabled || isLoading || e.isPrimary === false) return;
    isDraggingRef.current = true;
    startXRef.current = e.clientX;
    startTimeRef.current = Date.now();
    setIsDragging(true);
    setIsNudging(false);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDraggingRef.current || disabled || isLoading) return;
    const maxDrag = getMaxDrag();
    const delta = Math.max(0, Math.min(maxDrag, e.clientX - startXRef.current));
    setDragX(delta);
  };

  const handlePointerUpOrCancel = () => {
    if (!isDraggingRef.current) return;
    isDraggingRef.current = false;
    setIsDragging(false);

    const maxDrag = getMaxDrag();
    const durationMs = Date.now() - startTimeRef.current;

    if (dragX >= maxDrag * 0.75 && durationMs >= 60) {
      setDragX(maxDrag);
      if (typeof navigator !== 'undefined' && navigator.vibrate) {
        navigator.vibrate(60);
      }
      onConfirm();
      setTimeout(() => setDragX(0), 600);
    } else {
      const wasQuickTap = dragX < 25;
      setDragX(0);
      if (wasQuickTap) {
        setIsNudging(true);
        setTimeout(() => setIsNudging(false), 450);
      }
    }
  };

  const maxDrag = getMaxDrag();
  const progress = Math.min(1, dragX / maxDrag);
  const isEmerald = variant === 'emerald';

  return (
    <div className="space-y-1.5 select-none" dir="ltr">
      <div
        ref={trackRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUpOrCancel}
        onPointerCancel={handlePointerUpOrCancel}
        className={`relative w-full h-[60px] rounded-2xl p-1 flex items-center overflow-hidden touch-none cursor-pointer border transition-colors ${
          isEmerald
            ? 'bg-emerald-950/80 border-emerald-500/40 shadow-inner'
            : 'bg-rose-950/80 border-rose-500/40 shadow-inner'
        } ${disabled || isLoading ? 'opacity-60 pointer-events-none' : ''}`}
      >
        {/* Progress fill */}
        <div
          className={`absolute inset-y-0 left-0 rounded-2xl pointer-events-none ${
            isEmerald ? 'bg-emerald-500/25' : 'bg-rose-500/25'
          } ${isDragging ? '' : 'transition-all duration-200'}`}
          style={{ width: `${Math.max(60, dragX + 56)}px` }}
        />

        {/* Center label */}
        <div
          className="w-full text-center pl-12 pr-4 font-extrabold text-xs sm:text-sm tracking-wide pointer-events-none transition-opacity"
          style={{ opacity: Math.max(0.15, 1 - progress * 1.15) }}
        >
          <span className={isEmerald ? 'text-emerald-200' : 'text-rose-200'}>{label}</span>
        </div>

        {/* Draggable thumb */}
        <div
          className={`w-[52px] h-[52px] rounded-xl flex items-center justify-center shadow-lg shrink-0 z-10 ${
            isEmerald
              ? 'bg-gradient-to-br from-emerald-400 to-emerald-600 text-slate-950 shadow-emerald-500/30'
              : 'bg-gradient-to-br from-rose-500 to-rose-700 text-white shadow-rose-500/30'
          } ${isDragging ? '' : 'transition-transform duration-200'}`}
          style={{
            transform: `translateX(${isNudging ? 18 : dragX}px)`,
          }}
        >
          {isLoading ? (
            <RefreshCw className="w-5 h-5 animate-spin" />
          ) : (
            <ChevronsRight className="w-6 h-6 stroke-[2.5]" />
          )}
        </div>
      </div>

      <div className="flex items-center justify-center gap-1 text-[11px] text-slate-400">
        <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
        <span>{hintText}</span>
      </div>
    </div>
  );
}

export function WorkerAppPage() {
  const { empId } = useParams<{ empId: string }>();
  const { t, i18n } = useTranslation();

  const [activeTab, setActiveTab] = useState<'clock' | 'history' | 'notes'>('clock');
  const [profile, setProfile] = useState<WorkerProfile | null>(() => loadCachedProfile(empId));
  const [status, setStatus] = useState<WorkerStatus>(() => loadCachedStatus(empId));
  const [isLoadingProfile, setIsLoadingProfile] = useState<boolean>(() => !loadCachedProfile(empId));
  const [profileError, setProfileError] = useState<string | null>(null);
  const [hasPrivacyConsent, setHasPrivacyConsent] = useState<boolean>(() => {
    if (!empId) return true;
    try {
      const localConsent = localStorage.getItem(`${CONSENT_LOCAL_PREFIX}${empId}`);
      if (localConsent) return true;
      const cached = loadCachedProfile(empId);
      if (cached?.privacyConsentAt) return true;
    } catch {}
    return false;
  });
  const [isAcceptingConsent, setIsAcceptingConsent] = useState(false);

  // Network & Offline Queue
  const [isOnline, setIsOnline] = useState(typeof navigator !== 'undefined' ? navigator.onLine : true);
  const [pendingQueueCount, setPendingQueueCount] = useState(0);
  const [isSyncing, setIsSyncing] = useState(false);
  const [offlineNotice, setOfflineNotice] = useState<string | null>(null);

  // Geolocation
  const [geoResult, setGeoResult] = useState<GeoLocationResult | null>(null);
  const [geoError, setGeoError] = useState<string | null>(null);
  const [isLocating, setIsLocating] = useState(false);
  const [geofenceEval, setGeofenceEval] = useState<GeofenceStatus | null>(null);

  // Shift Timer
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  // Action Loading
  const [isSubmittingAction, setIsSubmittingAction] = useState(false);

  // Notes tab state
  const [noteText, setNoteText] = useState('');
  const [expenseAmount, setExpenseAmount] = useState('');
  const [noteStatusMessage, setNoteStatusMessage] = useState<string | null>(null);
  const [isSubmittingNote, setIsSubmittingNote] = useState(false);

  // History tab state
  const currentMonthStr = useMemo(() => getJerusalemParts(new Date()).dateStr.slice(0, 7), []);
  const [selectedMonth, setSelectedMonth] = useState(currentMonthStr);
  const [monthlySummary, setMonthlySummary] = useState<MonthlyReportSummary | null>(null);
  const [monthlyDays, setMonthlyDays] = useState<DailyReportRow[]>([]);
  const [reportGlobalStatus, setReportGlobalStatus] = useState<GlobalMonthlyEvaluation | null>(null);
  const [isLoadingReport, setIsLoadingReport] = useState(false);

  // PWA Install State
  const [deferredPrompt, setDeferredPrompt] = useState<any>(null);
  const [isStandalone, setIsStandalone] = useState(false);
  const [isIosDevice, setIsIosDevice] = useState(false);
  const [showInstallGuideModal, setShowInstallGuideModal] = useState(false);
  const [isInstallBannerDismissed, setIsInstallBannerDismissed] = useState(false);

  // Clock In & Clock Out Accidental Pocket Protection & Shift Completion Modal
  const [showClockInConfirm, setShowClockInConfirm] = useState(false);
  const [showClockOutConfirm, setShowClockOutConfirm] = useState(false);
  const [showShiftCompleteModal, setShowShiftCompleteModal] = useState(false);
  const shiftCompleteOpenedAtRef = useRef<number>(0);
  const openShiftCompleteModal = () => {
    shiftCompleteOpenedAtRef.current = Date.now();
    setShowShiftCompleteModal(true);
  };
  const closeShiftCompleteModal = () => {
    // Ignore mobile ghost taps / accidental double-taps immediately after sliding to confirm
    if (Date.now() - shiftCompleteOpenedAtRef.current < 800) return;
    setShowShiftCompleteModal(false);
  };
  const [scheduledEndTime, setScheduledEndTime] = useState<string | null>(null);
  const [showAutoCloseAlert, setShowAutoCloseAlert] = useState(false);
  const [autoCloseReason, setAutoCloseReason] = useState<'SCHEDULE' | 'STRICT_GPS' | null>(null);
  const [transitBanner, setTransitBanner] = useState<string | null>(null);
  const [completedShiftSummary, setCompletedShiftSummary] = useState<{
    hours: number;
    minutes: number;
    text: string;
    isCallout?: boolean;
    sessionIndex?: number;
    dayTotalNetHours?: number;
  } | null>(() => {
    try {
      if (!empId) return null;
      const raw = sessionStorage.getItem(`wt_last_shift_summary_${empId}`);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && parsed.savedAt && Date.now() - parsed.savedAt < 10 * 60 * 1000 && parsed.summary) {
        return parsed.summary;
      }
    } catch {}
    return null;
  });

  const saveCompletedShiftSummary = (summary: {
    hours: number;
    minutes: number;
    text: string;
    isCallout?: boolean;
    sessionIndex?: number;
    dayTotalNetHours?: number;
  } | null) => {
    setCompletedShiftSummary(summary);
    try {
      if (!empId) return;
      if (summary) {
        sessionStorage.setItem(
          `wt_last_shift_summary_${empId}`,
          JSON.stringify({ savedAt: Date.now(), summary })
        );
      } else {
        sessionStorage.removeItem(`wt_last_shift_summary_${empId}`);
      }
    } catch {}
  };

  // Auto-dismiss confirmation modals after 15 seconds of inactivity (anti-pocket safety)
  useEffect(() => {
    if (!showClockInConfirm && !showClockOutConfirm) return;
    const timer = setTimeout(() => {
      if (!isSubmittingAction) {
        setShowClockInConfirm(false);
        setShowClockOutConfirm(false);
      }
    }, 15000);
    return () => clearTimeout(timer);
  }, [showClockInConfirm, showClockOutConfirm, isSubmittingAction]);

  const playAlertChime = useCallback(() => {
    try {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(587.33, ctx.currentTime); // D5
      osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.15); // A5
      gain.gain.setValueAtTime(0.3, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.6);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.6);
    } catch {
      // Audio autoplay restrictions or unsupported
    }
  }, []);

  useEffect(() => {
    if (showAutoCloseAlert) {
      playAlertChime();
      if (navigator.vibrate) {
        navigator.vibrate([200, 100, 200, 100, 200]);
      }
    }
  }, [showAutoCloseAlert, playAlertChime]);

  const formatWorkedMessage = (hours: number, minutes: number, lang: string) => {
    if (lang === 'ru') {
      const getHourWord = (num: number) => {
        const mod10 = num % 10;
        const mod100 = num % 100;
        if (mod100 >= 11 && mod100 <= 19) return 'часов';
        if (mod10 === 1) return 'час';
        if (mod10 >= 2 && mod10 <= 4) return 'часа';
        return 'часов';
      };
      const getMinWord = (num: number) => {
        const mod10 = num % 10;
        const mod100 = num % 100;
        if (mod100 >= 11 && mod100 <= 19) return 'минут';
        if (mod10 === 1) return 'минута';
        if (mod10 >= 2 && mod10 <= 4) return 'минуты';
        return 'минут';
      };
      return `Сегодня вы отработали ${hours} ${getHourWord(hours)} ${minutes} ${getMinWord(minutes)}.`;
    }
    if (lang === 'he') {
      return `היום עבדת ${hours} שעות ו-${minutes} דקות.`;
    }
    if (lang === 'ar') {
      return `اليوم عملت ${hours} ساعة و ${minutes} دقيقة.`;
    }
    return `Today you worked ${hours} hours and ${minutes} minutes.`;
  };

  // 1. Detect PWA standalone mode and listen for install prompt
  useEffect(() => {
    const handleBeforeInstallPrompt = (e: any) => {
      e.preventDefault();
      setDeferredPrompt(e);
    };
    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);

    const standalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as any).standalone === true ||
      document.referrer.includes('android-app://');
    setIsStandalone(standalone);

    const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) && !(window as any).MSStream;
    setIsIosDevice(ios);

    return () => window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
  }, []);

  // 1.1 Persist current empId to localStorage and point manifest to dynamic endpoint
  useEffect(() => {
    if (empId) {
      try {
        localStorage.setItem('worktime_last_worker_empid', empId);
      } catch {}
      const manifestEl = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
      if (manifestEl) {
        manifestEl.href = `/api/manifest?empId=${encodeURIComponent(empId)}`;
      }
    }
  }, [empId]);

  // 2. Fetch worker profile (with local cache instant startup & 4.5s dead-zone timeout)
  const profileRef = useRef<WorkerProfile | null>(profile);
  profileRef.current = profile;

  const fetchProfile = useCallback(async () => {
    if (!empId) return;
    if (!profileRef.current) {
      setIsLoadingProfile(true);
    }
    setProfileError(null);

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 8000);

    try {
      const res = await api.get<{
        success: boolean;
        employee: WorkerProfile;
        status: WorkerStatus;
      }>(`/api/worker/profile/${empId}`, { signal: controller.signal });

      setIsOnline(true);
      setProfile(res.employee);
      saveCachedProfile(empId, res.employee);

      if (res.employee.privacyConsentAt) {
        try {
          localStorage.setItem(`${CONSENT_LOCAL_PREFIX}${empId}`, res.employee.privacyConsentAt);
        } catch {}
        setHasPrivacyConsent(true);
      }

      // Only overwrite local shift status if there are no unsynced offline logs waiting to flush.
      // If there ARE unsynced logs and we just confirmed server connectivity, flush them right away!
      const pendingCnt = await getPendingCount(empId);
      setPendingQueueCount(pendingCnt);
      if (pendingCnt === 0) {
        setStatus(res.status);
        saveCachedStatus(empId, res.status);
        setScheduledEndTime(res.status.scheduledEndTime ?? null);
        if (res.status.autoClosedDueToStrictGps) {
          setAutoCloseReason('STRICT_GPS');
          setShowAutoCloseAlert(true);
        } else if (res.status.autoClosedDueToShiftEnd) {
          setAutoCloseReason('SCHEDULE');
          setShowAutoCloseAlert(true);
        }
      } else {
        void triggerSync(empId);
      }
    } catch (err: any) {
      // If we already have a cached profile locally (e.g. underground parking lot), keep working seamlessly!
      if (profileRef.current) {
        if (
          err.name === 'AbortError' ||
          err.message?.includes('aborted') ||
          err.message?.includes('network') ||
          err.message?.includes('Failed to fetch') ||
          !navigator.onLine
        ) {
          setIsOnline(false);
        }
      } else {
        setProfileError(err.message || 'Worker not found');
      }
    } finally {
      clearTimeout(timeoutId);
      setIsLoadingProfile(false);
    }
  }, [empId]);

  const handleAcceptPrivacyConsent = async () => {
    if (!empId || isAcceptingConsent) return;
    setIsAcceptingConsent(true);
    const acceptedAt = new Date().toISOString();

    try {
      localStorage.setItem(`${CONSENT_LOCAL_PREFIX}${empId}`, acceptedAt);
    } catch {}
    setHasPrivacyConsent(true);

    if (profileRef.current) {
      const updated = { ...profileRef.current, privacyConsentAt: acceptedAt };
      setProfile(updated);
      saveCachedProfile(empId, updated);
    }

    try {
      const controller = new AbortController();
      const tId = setTimeout(() => controller.abort(), 4500);
      await api.post(
        '/api/worker/consent',
        { empId, acceptedAt },
        { signal: controller.signal }
      );
      clearTimeout(tId);
      try {
        localStorage.removeItem(`${CONSENT_PENDING_PREFIX}${empId}`);
      } catch {}
    } catch {
      try {
        localStorage.setItem(`${CONSENT_PENDING_PREFIX}${empId}`, acceptedAt);
      } catch {}
    } finally {
      setIsAcceptingConsent(false);
    }
  };

  useEffect(() => {
    fetchProfile();
  }, [fetchProfile]);

  // 3. Online/Offline & Sync Listeners
  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      if (empId) {
        triggerSync(empId);
      }
    };
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    let unsubscribe = () => {};
    if (empId) {
      getPendingCount(empId).then(setPendingQueueCount);
      unsubscribe = onQueueChange((count) => setPendingQueueCount(count));
    }

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      unsubscribe();
    };
  }, [empId]);

  // 4. Offline Queue Sync function
  const isSyncingRef = useRef(false);
  const triggerSync = async (targetEmpId: string) => {
    if (isSyncingRef.current) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    isSyncingRef.current = true;
    setIsSyncing(true);
    try {
      // Flush any pending offline privacy consent first
      try {
        const pendingConsent = localStorage.getItem(`${CONSENT_PENDING_PREFIX}${targetEmpId}`);
        if (pendingConsent) {
          await api.post('/api/worker/consent', {
            empId: targetEmpId,
            acceptedAt: pendingConsent,
          });
          localStorage.removeItem(`${CONSENT_PENDING_PREFIX}${targetEmpId}`);
        }
      } catch {}

      const res = await flushOfflineQueue(targetEmpId, async (logs: OfflineLogItem[]) => {
        try {
          const syncRes = await api.post<{ success: boolean; count: number }>(
            '/api/worker/sync',
            {
              empId: targetEmpId,
              logs: logs.map((l) => ({
                empId: l.empId,
                action: l.action,
                lat: l.lat ?? null,
                lng: l.lng ?? null,
                dateTime: l.dateTime,
                ...(l.note ? { note: l.note } : {}),
                ...(typeof l.expense === 'number' ? { expense: l.expense } : {}),
              })),
            }
          );
          if (syncRes.success) {
            setIsOnline(true);
          }
          return syncRes.success;
        } catch (e) {
          return false;
        }
      });

      if (res.success) {
        setIsOnline(true);
        if (res.count > 0) {
          setOfflineNotice(t('worker.syncSuccess'));
          setTimeout(() => setOfflineNotice(null), 4000);
          fetchProfile();
        }
      }
    } catch (e) {
      // Sync failed
    } finally {
      isSyncingRef.current = false;
      setIsSyncing(false);
    }
  };

  // Automatic background reconnect & offline queue sync every 10s when offline or pending logs exist
  useEffect(() => {
    if (!empId || (isOnline && pendingQueueCount === 0)) return;

    const retryInterval = setInterval(() => {
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;
      if (pendingQueueCount > 0) {
        void triggerSync(empId);
      } else if (!isOnline) {
        void fetchProfile();
      }
    }, 10000);

    return () => clearInterval(retryInterval);
  }, [empId, isOnline, pendingQueueCount, fetchProfile]);

  // 5. GPS Location Check

  const refreshLocation = useCallback(async () => {
    setIsLocating(true);
    setGeoError(null);
    try {
      const coords = await getCurrentCoordinates(10000);
      setGeoResult(coords);

      const curProfile = profileRef.current;
      if (curProfile && !curProfile.isMobile) {
        const ev = evaluateWorkerGeofence(coords.lat, coords.lng, curProfile);
        setGeofenceEval(ev);
      }
    } catch (err: any) {
      setGeoError(err.message || t('worker.gpsError'));
    } finally {
      setIsLocating(false);
    }
  }, [t]);

  useEffect(() => {
    if (profile?.empId) {
      refreshLocation();
    }
  }, [profile?.empId, refreshLocation]);

  // Assigned sites count & automatic strict-GPS site transition eligibility
  const assignedSitesCount = useMemo(() => {
    if (!profile || profile.isMobile) return 0;
    if (profile.sites && profile.sites.length > 0) {
      return profile.sites.filter((s) => Number(s.lat) && Number(s.lng) && Number(s.radius)).length;
    }
    return profile.geofence?.lat && profile.geofence?.lng && profile.geofence?.radius ? 1 : 0;
  }, [profile]);

  const canAutoSwitchSites = Boolean(
    profile && !profile.isMobile && (profile.strictGps || profile.multiSiteTransit) && assignedSitesCount >= 2
  );

  // Strict GPS / Multi-Site Watcher when on shift OR waiting for arrival at another assigned site
  const shouldWatchGps = Boolean(
    profile &&
      !profile.isMobile &&
      (((profile.strictGps || profile.multiSiteTransit) && status.isOnShift) ||
        (canAutoSwitchSites && !status.isOnShift && status.lastExitedSiteName))
  );

  useEffect(() => {
    if (!shouldWatchGps || typeof navigator === 'undefined' || !navigator.geolocation) {
      return;
    }

    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        setGeoResult({
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
          timestamp: pos.timestamp,
        });

        const curProfile = profileRef.current;
        if (curProfile && !curProfile.isMobile) {
          const ev = evaluateWorkerGeofence(pos.coords.latitude, pos.coords.longitude, curProfile);
          setGeofenceEval(ev);
        }
      },
      () => {},
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 10000 }
    );

    return () => navigator.geolocation.clearWatch(watchId);
  }, [shouldWatchGps]);

  // 6. Live Shift Timer
  useEffect(() => {
    if (!status.isOnShift || !status.lastActionTime) {
      setElapsedSeconds(0);
      return;
    }

    const calcElapsed = () => {
      const startMs = new Date(status.lastActionTime!).getTime();
      const nowMs = Date.now();
      const diffSec = Math.max(0, Math.floor((nowMs - startMs) / 1000));
      setElapsedSeconds(diffSec);
    };

    calcElapsed();
    const interval = setInterval(calcElapsed, 1000);
    return () => clearInterval(interval);
  }, [status.isOnShift, status.lastActionTime]);

  const formattedTimer = useMemo(() => {
    const hours = Math.floor(elapsedSeconds / 3600);
    const minutes = Math.floor((elapsedSeconds % 3600) / 60);
    const seconds = elapsedSeconds % 60;
    const pad = (n: number) => n.toString().padStart(2, '0');
    return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
  }, [elapsedSeconds]);

  // 6.1 Check for scheduled end time expiration when autoCloseShift is enabled
  useEffect(() => {
    if (!status.isOnShift || !profile?.autoCloseShift || !scheduledEndTime) {
      return;
    }

    const checkScheduledEnd = () => {
      const scheduledEndMs = new Date(scheduledEndTime).getTime();
      const nowMs = Date.now();
      if (nowMs >= scheduledEndMs && !isSubmittingAction) {
        handleClockAction('AUTO_EXIT');
      }
    };

    checkScheduledEnd();
    const interval = setInterval(checkScheduledEnd, 2000);
    return () => clearInterval(interval);
  }, [status.isOnShift, profile?.autoCloseShift, scheduledEndTime, isSubmittingAction]);

  // Strict GPS out-of-bounds auto-exit monitor
  const outOfZoneCountRef = useRef(0);
  const lastVisibilityResumeRef = useRef<number>(Date.now());
  const lastAutoSwitchAttemptRef = useRef<{ siteName: string; ts: number } | null>(null);

  const buildNextWorkerStatus = (
    prev: WorkerStatus,
    params: {
      action: 'CLOCK_IN' | 'CLOCK_OUT' | 'AUTO_EXIT';
      loggedAction?: string;
      actionTime: string;
      shiftStartTime?: string;
      transitionToSite?: string | null;
      activeEvalSite?: string | null;
    }
  ): WorkerStatus => {
    if (params.action === 'CLOCK_IN') {
      return {
        ...prev,
        isOnShift: true,
        lastAction: params.loggedAction || 'CLOCK_IN',
        lastActionTime: params.shiftStartTime || params.actionTime,
        lastExitedSiteName: null,
        activeSiteName:
          params.transitionToSite || params.activeEvalSite || prev.activeSiteName || null,
      };
    }

    return {
      ...prev,
      isOnShift: false,
      lastAction: params.loggedAction || params.action,
      lastActionTime: params.actionTime,
      lastExitedSiteName: canAutoSwitchSites
        ? prev.activeSiteName || params.activeEvalSite || prev.lastExitedSiteName || null
        : null,
      activeSiteName: null,
    };
  };

  // 7. Clock In / Out Action Handlers
  const handleClockAction = async (
    action: 'CLOCK_IN' | 'CLOCK_OUT' | 'AUTO_EXIT',
    customNote?: string,
    reason?: 'SCHEDULE' | 'STRICT_GPS',
    options?: { isAuto?: boolean }
  ) => {
    if (!empId || isSubmittingAction) return;

    if (navigator.vibrate) {
      navigator.vibrate(action === 'AUTO_EXIT' ? [200, 100, 200, 100, 200] : [100, 50, 100]);
    }

    setIsSubmittingAction(true);
    setOfflineNotice(null);

    if (action === 'AUTO_EXIT') {
      setAutoCloseReason(reason || 'SCHEDULE');
    }

    let activeGeo = geoResult;
    let activeEval = geofenceEval;

    // Actively obtain fresh GPS coordinates if stale (>20s) or missing for non-mobile workers
    if (profile && !profile.isMobile) {
      const isStale = !activeGeo || Date.now() - activeGeo.timestamp > 20000;
      if (isStale && typeof navigator !== 'undefined' && navigator.geolocation) {
        try {
          setIsLocating(true);
          const freshCoords = await getCurrentCoordinates(action === 'CLOCK_IN' ? 10000 : 5000);
          activeGeo = freshCoords;
          setGeoResult(freshCoords);
          setGeoError(null);
          activeEval = evaluateWorkerGeofence(freshCoords.lat, freshCoords.lng, profile);
          setGeofenceEval(activeEval);
        } catch (gErr: any) {
          setGeoError(gErr.message || t('worker.gpsError'));
        } finally {
          setIsLocating(false);
        }
      } else if (activeGeo && !activeEval) {
        activeEval = evaluateWorkerGeofence(activeGeo.lat, activeGeo.lng, profile);
        setGeofenceEval(activeEval);
      }
    }

    // On manual CLOCK_OUT or offline CLOCK_IN: attach appropriate note
    let effectiveNote = customNote;

    // If CLOCK_IN, enforce GPS requirement and geofence boundary locally (unless in an offline underground zone without GPS)
    if (action === 'CLOCK_IN' && profile && !profile.isMobile) {
      const hasGeofenceConfig = (profile.sites && profile.sites.length > 0) || Boolean(profile.geofence);
      if (hasGeofenceConfig) {
        if (!activeGeo) {
          if (!isOnline || !navigator.onLine) {
            effectiveNote =
              effectiveNote ||
              t('worker.offlineClockInUndergroundNote', {
                defaultValue: 'Вход в офлайн-зоне (подземный паркинг / слабый сигнал GPS)',
              });
          } else {
            if (!options?.isAuto) {
              alert(t('worker.geoDenied'));
            }
            setIsSubmittingAction(false);
            return;
          }
        } else if (activeEval && !activeEval.isInside) {
          if (!options?.isAuto) {
            alert(
              t('worker.geoOutBlock', {
                dist: activeEval.distanceMeters,
                radius: activeEval.allowedRadius,
              })
            );
          }
          setIsSubmittingAction(false);
          return;
        }
      }
    }

    if (action === 'CLOCK_OUT' && profile && !profile.isMobile && !effectiveNote) {
      if (activeEval && !activeEval.isInside) {
        const targetSite = activeEval.targetName ? ` "${activeEval.targetName}"` : '';
        const dist = Math.round(activeEval.distanceMeters);
        if (profile.strictGps) {
          effectiveNote =
            t('worker.strictExitNote', { site: targetSite, dist }) ||
            `Покинул объект${targetSite} (строгий GPS, ${dist}м)`;
        } else {
          effectiveNote = `Выход вне объекта${targetSite} (${dist}м)`;
        }
      } else if (!activeGeo && profile.strictGps) {
        effectiveNote = 'Выход без GPS (геолокация отключена)';
      }
    }

    const actionTime = new Date().toISOString();
    const lat = activeGeo?.lat ?? null;
    const lng = activeGeo?.lng ?? null;
    const fallbackH = Math.floor(elapsedSeconds / 3600);
    const fallbackM = Math.floor((elapsedSeconds % 3600) / 60);

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      // Offline: Enqueue to IndexedDB
      await enqueueOfflineLog({
        empId,
        action,
        lat,
        lng,
        dateTime: actionTime,
        note: effectiveNote,
      });

      const previousExitedSite = status.lastExitedSiteName;
      setStatus((prev) => {
        const nextOfflineStatus = buildNextWorkerStatus(prev, {
          action,
          actionTime,
          activeEvalSite: activeEval?.targetName,
        });
        saveCachedStatus(empId, nextOfflineStatus);
        return nextOfflineStatus;
      });

      if (action === 'CLOCK_IN') {
        setShowClockInConfirm(false);
        saveCompletedShiftSummary(null);
        if (options?.isAuto && activeEval?.targetName && previousExitedSite && activeEval.targetName !== previousExitedSite) {
          setShowAutoCloseAlert(false);
          playAlertChime();
          setTransitBanner(
            t('worker.transitResumedBanner', {
              from: previousExitedSite,
              to: activeEval.targetName,
            })
          );
        }
      } else if (action === 'CLOCK_OUT') {
        const msg = formatWorkedMessage(fallbackH, fallbackM, i18n.language);
        saveCompletedShiftSummary({ hours: fallbackH, minutes: fallbackM, text: msg });
        setShowClockOutConfirm(false);
        openShiftCompleteModal();
      } else if (action === 'AUTO_EXIT') {
        const msg = formatWorkedMessage(fallbackH, fallbackM, i18n.language);
        saveCompletedShiftSummary({ hours: fallbackH, minutes: fallbackM, text: msg });
        setShowAutoCloseAlert(true);
      }

      setOfflineNotice(t('worker.offlineNotice'));
      setIsSubmittingAction(false);
      return;
    }

    // Online: Send direct API request (9s timeout covers Neon/Vercel cold starts while falling back cleanly in dead zones)
    const logController = new AbortController();
    const logTimeoutId = setTimeout(() => logController.abort(), 9000);
    try {
      const res = await api.post<{
        success: boolean;
        log: any;
        shiftStartTime?: string;
        siteTransition?: { fromSite: string; toSite: string } | null;
        todaySummary?: any;
      }>(
        '/api/worker/log',
        {
          empId,
          action,
          lat,
          lng,
          note: effectiveNote,
        },
        { signal: logController.signal }
      );

      if (res.success) {
        setIsOnline(true);
        setStatus((prev) => {
          const nextOnlineStatus = buildNextWorkerStatus(prev, {
            action,
            loggedAction: res.log?.action || action,
            actionTime: res.log?.dateTime || actionTime,
            shiftStartTime: res.shiftStartTime,
            transitionToSite: res.siteTransition?.toSite,
            activeEvalSite: activeEval?.targetName,
          });
          saveCachedStatus(empId, nextOnlineStatus);
          return nextOnlineStatus;
        });
        refreshLocation();

        if (action === 'CLOCK_IN') {
          setShowClockInConfirm(false);
          saveCompletedShiftSummary(null);
          if (res.siteTransition) {
            setShowAutoCloseAlert(false);
            playAlertChime();
            setTransitBanner(
              t('worker.transitResumedBanner', {
                from: res.siteTransition.fromSite,
                to: res.siteTransition.toSite,
              })
            );
          }
          fetchProfile();
        } else if (action === 'CLOCK_OUT') {
          const h = res.todaySummary?.hours ?? fallbackH;
          const m = res.todaySummary?.minutes ?? fallbackM;
          const msg = formatWorkedMessage(h, m, i18n.language);
          saveCompletedShiftSummary({
            hours: h,
            minutes: m,
            text: msg,
            isCallout: res.todaySummary?.isCallout,
            sessionIndex: res.todaySummary?.sessionIndex,
            dayTotalNetHours: res.todaySummary?.dayTotalNetHours,
          });
          setShowClockOutConfirm(false);
          openShiftCompleteModal();
          fetchProfile();
        } else if (action === 'AUTO_EXIT') {
          const h = res.todaySummary?.hours ?? fallbackH;
          const m = res.todaySummary?.minutes ?? fallbackM;
          const msg = formatWorkedMessage(h, m, i18n.language);
          saveCompletedShiftSummary({
            hours: h,
            minutes: m,
            text: msg,
            isCallout: res.todaySummary?.isCallout,
            sessionIndex: res.todaySummary?.sessionIndex,
            dayTotalNetHours: res.todaySummary?.dayTotalNetHours,
          });
          setShowAutoCloseAlert(true);
          fetchProfile();
        }
      }
    } catch (err: any) {
      // If network failed or timed out during online attempt (e.g. underground parking lot), gracefully fallback to offline queue
      if (
        err.name === 'AbortError' ||
        err.message?.includes('aborted') ||
        err.message?.includes('network') ||
        err.message?.includes('Failed to fetch') ||
        !navigator.onLine
      ) {
        setIsOnline(false);
        await enqueueOfflineLog({
          empId,
          action,
          lat,
          lng,
          dateTime: actionTime,
          note:
            effectiveNote ||
            (action === 'CLOCK_IN' && !activeGeo
              ? t('worker.offlineClockInWeakNote', {
                  defaultValue: 'Вход в офлайн-зоне (слабый сигнал)',
                })
              : undefined),
        });

        const previousExitedSite = status.lastExitedSiteName;
        setStatus((prev) => {
          const nextOfflineStatus = buildNextWorkerStatus(prev, {
            action,
            actionTime,
            activeEvalSite: activeEval?.targetName,
          });
          saveCachedStatus(empId, nextOfflineStatus);
          return nextOfflineStatus;
        });

        if (action === 'CLOCK_IN') {
          setShowClockInConfirm(false);
          if (options?.isAuto && activeEval?.targetName && previousExitedSite && activeEval.targetName !== previousExitedSite) {
            setShowAutoCloseAlert(false);
            playAlertChime();
            setTransitBanner(
              t('worker.transitResumedBanner', {
                from: previousExitedSite,
                to: activeEval.targetName,
              })
            );
          }
        } else if (action === 'CLOCK_OUT') {
          const msg = formatWorkedMessage(fallbackH, fallbackM, i18n.language);
          saveCompletedShiftSummary({ hours: fallbackH, minutes: fallbackM, text: msg });
          setShowClockOutConfirm(false);
          openShiftCompleteModal();
        } else if (action === 'AUTO_EXIT') {
          const msg = formatWorkedMessage(fallbackH, fallbackM, i18n.language);
          saveCompletedShiftSummary({ hours: fallbackH, minutes: fallbackM, text: msg });
          setShowAutoCloseAlert(true);
        }

        setOfflineNotice(t('worker.offlineNotice'));
      } else {
        if (!options?.isAuto) {
          alert(err.message || 'Error recording shift action');
        }
      }
    } finally {
      clearTimeout(logTimeoutId);
      setIsSubmittingAction(false);
    }
  };

  // Strict GPS / Multi-Site Transit out-of-bounds auto-exit monitor
  useEffect(() => {
    const isStrictOrTransit = Boolean(profile?.strictGps || profile?.multiSiteTransit);
    if (!isStrictOrTransit || !status.isOnShift || profile?.isMobile || !geofenceEval || isSubmittingAction) {
      outOfZoneCountRef.current = 0;
      return;
    }

    if (!geofenceEval.isInside) {
      const accuracy = geoResult?.accuracy || 0;
      const justResumed = Date.now() - lastVisibilityResumeRef.current < 15000;
      const isDefinitiveExit =
        geofenceEval.distanceMeters > geofenceEval.allowedRadius + Math.min(accuracy, 120) ||
        geofenceEval.distanceMeters > Math.max(150, geofenceEval.allowedRadius * 1.5);
      const isReliableAccuracy = accuracy <= 250;

      if (isDefinitiveExit || isReliableAccuracy || justResumed) {
        outOfZoneCountRef.current += 1;
        if (isDefinitiveExit || justResumed || outOfZoneCountRef.current >= 2) {
          outOfZoneCountRef.current = 0;
          const targetSite = geofenceEval.targetName ? ` "${geofenceEval.targetName}"` : '';
          const dist = Math.round(geofenceEval.distanceMeters);
          const note =
            t('worker.strictExitNote', {
              site: targetSite,
              dist,
            }) || `Покинул объект${targetSite} (строгий GPS, ${dist}м)`;

          handleClockAction('AUTO_EXIT', note, 'STRICT_GPS', { isAuto: true });
        }
      }
    } else {
      outOfZoneCountRef.current = 0;
    }
  }, [
    profile?.strictGps,
    profile?.multiSiteTransit,
    profile?.isMobile,
    status.isOnShift,
    geofenceEval,
    geoResult?.accuracy,
    isSubmittingAction,
    t,
  ]);

  // Simple Site Transition for Strict GPS / Multi-Site Workers:
  // 1. Direct site switch while previous shift is active (phone was asleep in pocket during drive):
  //    Close Site A & open fresh CLOCK_IN at Site B starting from 00:00:00.
  useEffect(() => {
    const isFreshGeo = Boolean(geoResult && Date.now() - geoResult.timestamp <= 60000);
    if (
      !canAutoSwitchSites ||
      !isFreshGeo ||
      !status.isOnShift ||
      !status.activeSiteName ||
      !geofenceEval?.isInside ||
      !geofenceEval.targetName ||
      geofenceEval.targetName === status.activeSiteName ||
      isSubmittingAction
    ) {
      return;
    }

    const now = Date.now();
    const prevAttempt = lastAutoSwitchAttemptRef.current;
    if (prevAttempt && prevAttempt.siteName === geofenceEval.targetName && now - prevAttempt.ts < 20000) {
      return;
    }
    lastAutoSwitchAttemptRef.current = { siteName: geofenceEval.targetName, ts: now };

    handleClockAction('CLOCK_IN', undefined, undefined, { isAuto: true });
  }, [
    canAutoSwitchSites,
    geoResult?.timestamp,
    status.isOnShift,
    status.activeSiteName,
    geofenceEval?.isInside,
    geofenceEval?.targetName,
    isSubmittingAction,
  ]);

  // 2. Automatic fresh CLOCK_IN upon arrival at another assigned site after leaving previous site:
  useEffect(() => {
    const isFreshGeo = Boolean(geoResult && Date.now() - geoResult.timestamp <= 60000);
    if (
      !canAutoSwitchSites ||
      !isFreshGeo ||
      status.isOnShift ||
      !status.lastExitedSiteName ||
      !geofenceEval?.isInside ||
      !geofenceEval.targetName ||
      geofenceEval.targetName === status.lastExitedSiteName ||
      isSubmittingAction
    ) {
      return;
    }

    const now = Date.now();
    const prevAttempt = lastAutoSwitchAttemptRef.current;
    if (prevAttempt && prevAttempt.siteName === geofenceEval.targetName && now - prevAttempt.ts < 20000) {
      return;
    }
    lastAutoSwitchAttemptRef.current = { siteName: geofenceEval.targetName, ts: now };

    handleClockAction('CLOCK_IN', undefined, undefined, { isAuto: true });
  }, [
    canAutoSwitchSites,
    geoResult?.timestamp,
    status.isOnShift,
    status.lastExitedSiteName,
    geofenceEval?.isInside,
    geofenceEval?.targetName,
    isSubmittingAction,
  ]);

  // Re-check profile & location on tab focus or screen unlock (throttled to avoid duplicate focus+visibilitychange bursts)
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        const now = Date.now();
        if (now - lastVisibilityResumeRef.current < 4000) return;
        lastVisibilityResumeRef.current = now;
        if (empId && pendingQueueCount > 0) {
          void triggerSync(empId);
        }
        fetchProfile();
        refreshLocation();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('focus', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('focus', handleVisibilityChange);
    };
  }, [empId, pendingQueueCount, fetchProfile, refreshLocation]);

  // Periodic active polling for strict GPS / multi-site transit workers
  useEffect(() => {
    if (!shouldWatchGps) return;

    const interval = setInterval(() => {
      if (!isSubmittingAction && !isLocating) {
        refreshLocation();
      }
    }, 15000);

    return () => clearInterval(interval);
  }, [shouldWatchGps, isSubmittingAction, isLocating, refreshLocation]);

  // 8. Notes & Expenses Handler
  const handleSaveNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!empId || isSubmittingNote || (!noteText && !expenseAmount)) return;

    setIsSubmittingNote(true);
    setNoteStatusMessage(null);

    const expenseNum = expenseAmount ? parseFloat(expenseAmount) : 0;
    const actionTime = new Date().toISOString();

    if (!isOnline) {
      await enqueueOfflineLog({
        empId,
        action: 'AUTO_PAUSE', // marker action for offline note
        lat: geoResult?.lat ?? null,
        lng: geoResult?.lng ?? null,
        dateTime: actionTime,
        note: noteText,
        expense: expenseNum,
      });
      setNoteStatusMessage(t('worker.noteSaved'));
      setNoteText('');
      setExpenseAmount('');
      setIsSubmittingNote(false);
      return;
    }

    try {
      await api.post('/api/worker/notes', {
        empId,
        noteText,
        expense: expenseNum,
      });
      setNoteStatusMessage(t('worker.noteSaved'));
      setNoteText('');
      setExpenseAmount('');
    } catch (err: any) {
      setNoteStatusMessage('Failed to save note');
    } finally {
      setIsSubmittingNote(false);
    }
  };

  // 9. Load Monthly Report
  const loadMonthlyReport = useCallback(async () => {
    if (!empId) return;
    try {
      setIsLoadingReport(true);
      const res = await api.get<{
        success: boolean;
        summary: MonthlyReportSummary;
        days: DailyReportRow[];
        globalMonthlyStatus?: GlobalMonthlyEvaluation | null;
      }>(`/api/worker/report/${empId}?month=${selectedMonth}`);

      setMonthlySummary(res.summary);
      setMonthlyDays(res.days);
      setReportGlobalStatus(res.globalMonthlyStatus || null);
    } catch (err) {
      // Failed to load report
    } finally {
      setIsLoadingReport(false);
    }
  }, [empId, selectedMonth]);

  useEffect(() => {
    if (activeTab === 'history') {
      loadMonthlyReport();
    }
  }, [activeTab, loadMonthlyReport]);

  const handleInstallClick = async () => {
    if (deferredPrompt) {
      deferredPrompt.prompt();
      const { outcome } = await deferredPrompt.userChoice;
      if (outcome === 'accepted') {
        setDeferredPrompt(null);
        setIsStandalone(true);
      }
    } else {
      setShowInstallGuideModal(true);
    }
  };

  // Profile Loading / Error screens
  if (isLoadingProfile) {
    return (
      <div className="min-h-screen max-w-md mx-auto flex flex-col items-center justify-center p-4 bg-slate-950 text-white">
        <RefreshCw className="w-10 h-10 text-emerald-500 animate-spin mb-4" />
        <p className="text-slate-400 font-medium">{t('worker.loadingProfile')}</p>
      </div>
    );
  }

  if (profileError || !profile) {
    return (
      <div className="min-h-screen max-w-md mx-auto flex flex-col items-center justify-center p-6 bg-slate-950 text-white text-center">
        <AlertCircle className="w-14 h-14 text-rose-500 mb-4" />
        <h1 className="text-xl font-bold mb-2">{t('worker.empNotFoundTitle')}</h1>
        <p className="text-slate-400 text-sm mb-6">
          {t('worker.empNotFoundDesc')}
        </p>
        <div className="text-xs text-slate-600 font-mono">ID: {empId}</div>
      </div>
    );
  }

  return (
    <div className="min-h-screen max-w-md mx-auto flex flex-col justify-between bg-slate-950 text-white antialiased select-none pb-20">
      {/* 1. Header with Statuses & Language Switcher */}
      <header className="p-4 border-b border-slate-800/80 bg-slate-900/60 backdrop-blur sticky top-0 z-20">
        <div className="flex justify-between items-center mb-2.5">
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-wider text-emerald-400">
              {profile.companyName}
            </div>
            <h1 className="text-lg font-black tracking-tight text-white">{profile.name}</h1>
            {profile.position && (
              <div className="text-xs text-slate-400 font-medium mt-0.5">{profile.position}</div>
            )}
          </div>

          {/* Language Switcher Buttons & Logout */}
          <div className="flex items-center gap-1.5">
            <div className="flex items-center gap-1 bg-slate-800 p-1 rounded-xl border border-slate-700/60">
              <Globe className="w-3.5 h-3.5 text-slate-400 ml-1 mr-0.5" />
              {(['ru', 'he', 'en', 'ar'] as const).map((lang) => (
                <button
                  key={lang}
                  onClick={() => changeLanguage(lang)}
                  className={`px-2 py-0.5 text-xs font-bold rounded-lg transition ${
                    i18n.language === lang
                      ? 'bg-emerald-600 text-white shadow-sm'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {lang.toUpperCase()}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Status badges row */}
        <div className="flex items-center justify-between text-xs pt-1">
          <div className="flex items-center gap-2">
            {/* Online / Offline status (tapping offline badge retries connection & sync) */}
            <button
              type="button"
              onClick={() => {
                if (!isOnline && empId) {
                  if (pendingQueueCount > 0) {
                    void triggerSync(empId);
                  } else {
                    void fetchProfile();
                  }
                }
              }}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full font-medium border transition ${
                isOnline
                  ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20 cursor-default'
                  : 'bg-amber-500/15 text-amber-300 border-amber-500/35 hover:bg-amber-500/25 cursor-pointer'
              }`}
            >
              {isOnline ? <Wifi className="w-3 h-3" /> : <WifiOff className="w-3 h-3" />}
              {isOnline ? t('worker.online') : t('worker.offline')}
            </button>

            {/* Pending queue badge (always clickable when not actively syncing so user is never deadlocked) */}
            {pendingQueueCount > 0 && (
              <button
                type="button"
                onClick={() => empId && triggerSync(empId)}
                disabled={isSyncing}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full font-medium bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 hover:bg-indigo-500/30 transition disabled:opacity-50"
              >
                <RefreshCw className={`w-3 h-3 ${isSyncing ? 'animate-spin' : ''}`} />
                {t('worker.syncQueue', { count: pendingQueueCount })}
              </button>
            )}

            {/* PWA Install Button (shown when opened in standard browser) */}
            {!isStandalone && (
              <button
                onClick={handleInstallClick}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full font-semibold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 hover:bg-emerald-500/30 transition text-[11px]"
                title={t('worker.installPwa')}
              >
                <Smartphone className="w-3 h-3" />
                <span>{t('worker.installPwa')}</span>
              </button>
            )}
          </div>

          {/* GPS Quick Status */}
          <button
            onClick={refreshLocation}
            className="inline-flex items-center gap-1 text-slate-400 hover:text-emerald-400 transition"
            title={t('worker.refreshGps')}
          >
            <Compass className={`w-3.5 h-3.5 ${isLocating ? 'animate-spin text-emerald-400' : ''}`} />
            <span className="text-[11px] font-mono">
              {geoResult ? `±${Math.round(geoResult.accuracy)}m` : 'GPS'}
            </span>
          </button>
        </div>
      </header>

      {/* Prominent PWA Install Notice Banner for Mobile Browser */}
      {!isStandalone && !isInstallBannerDismissed && (
        <div className="bg-gradient-to-r from-emerald-950/90 via-teal-950/90 to-slate-900 border-b border-emerald-500/30 p-3 text-xs text-emerald-100 flex items-center justify-between shadow-lg">
          <div className="flex items-center gap-2.5 flex-1 min-w-0 mr-2">
            <div className="w-8 h-8 rounded-lg bg-emerald-500/20 border border-emerald-500/40 flex items-center justify-center shrink-0 text-emerald-400">
              <Smartphone className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="font-bold text-white text-xs truncate">
                {t('worker.installPwaTitle')}
              </div>
              <div className="text-[11px] text-emerald-300/80 truncate">
                {t('worker.installPwaSubtitle')}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={handleInstallClick}
              className="px-3 py-1.5 bg-emerald-500 hover:bg-emerald-400 active:scale-95 text-slate-950 font-bold rounded-lg transition text-xs shadow-sm flex items-center gap-1"
            >
              <Download className="w-3 h-3" />
              <span>{t('worker.installPwa')}</span>
            </button>
            <button
              onClick={() => setIsInstallBannerDismissed(true)}
              className="text-slate-400 hover:text-white font-bold px-1.5 text-base leading-none"
              title={t('worker.close')}
            >
              ×
            </button>
          </div>
        </div>
      )}

      {/* Offline Alert Banner */}
      {offlineNotice && (
        <div className="bg-amber-950/80 border-b border-amber-700/50 p-3 text-xs text-amber-200 flex items-center justify-between animate-fadeIn">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 flex-shrink-0 text-amber-400" />
            <span>{offlineNotice}</span>
          </div>
          <button onClick={() => setOfflineNotice(null)} className="text-amber-400 font-bold px-2">
            ×
          </button>
        </div>
      )}

      {/* Main Tab Content Area */}
      <main className="flex-1 p-4 flex flex-col justify-start">
        {/* ================= TAB 1: CLOCK IN / OUT ================= */}
        {activeTab === 'clock' && (
          <div className="flex-1 flex flex-col justify-between py-2">
            {/* Geofence / Location Card */}
            <div className="bg-slate-900/80 rounded-2xl p-3.5 border border-slate-800/80 shadow-md mb-4">
              <div className="flex items-start justify-between">
                <div className="flex items-center gap-2.5">
                  <div
                    className={`w-9 h-9 rounded-xl flex items-center justify-center ${
                      profile.isMobile
                        ? 'bg-slate-800 text-slate-300'
                        : geofenceEval?.isInside
                        ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'
                        : 'bg-rose-500/20 text-rose-400 border border-rose-500/30'
                    }`}
                  >
                    <MapPin className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="text-xs font-semibold text-slate-200">
                      {profile.isMobile
                        ? t('worker.mobileWorker')
                        : geofenceEval?.isInside
                        ? geofenceEval.targetName
                          ? `${t('worker.insideGeofence', { dist: geofenceEval.distanceMeters })} • ${geofenceEval.targetName}`
                          : t('worker.insideGeofence', { dist: geofenceEval.distanceMeters })
                        : geofenceEval
                        ? geofenceEval.targetName
                          ? `${t('worker.outsideGeofence', {
                              dist: geofenceEval.distanceMeters,
                              radius: geofenceEval.allowedRadius,
                            })} • ${geofenceEval.targetName}`
                          : t('worker.outsideGeofence', {
                              dist: geofenceEval.distanceMeters,
                              radius: geofenceEval.allowedRadius,
                            })
                        : isLocating
                        ? t('worker.gpsSearching')
                        : t('worker.gpsActive')}
                    </div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      {geoError ? (
                        <span className="text-rose-400">{geoError}</span>
                      ) : geoResult ? (
                        t('worker.coords', { lat: geoResult.lat.toFixed(4), lng: geoResult.lng.toFixed(4) })
                      ) : (
                        t('worker.locating')
                      )}
                    </div>
                  </div>
                </div>

                <button
                  onClick={refreshLocation}
                  disabled={isLocating}
                  className="p-1.5 rounded-lg bg-slate-800 text-slate-400 hover:text-white transition active:scale-95"
                >
                  <RefreshCw className={`w-4 h-4 ${isLocating ? 'animate-spin' : ''}`} />
                </button>
              </div>
            </div>

            {/* Global Employee Contract Progress & 3-Day Alert Card */}
            {profile.isGlobal && profile.globalMonthlyStatus && (
              <div
                className={`rounded-2xl p-3.5 border shadow-md mb-4 ${
                  profile.globalMonthlyStatus.status === 'underworked'
                    ? 'bg-amber-950/50 border-amber-500/40'
                    : profile.globalMonthlyStatus.status === 'overworked'
                    ? 'bg-purple-950/50 border-purple-500/40'
                    : 'bg-slate-900/80 border-slate-800/80'
                }`}
              >
                <div className="flex items-center justify-between text-xs mb-1.5">
                  <span className="font-bold text-slate-200 flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5 text-indigo-400" />
                    {t('worker.globalContractCardTitle')}
                  </span>
                  <span className="font-mono font-bold text-indigo-300">
                    {t('worker.globalProgressLabel', {
                      worked: profile.globalMonthlyStatus.workedHours,
                      target: profile.globalMonthlyStatus.contractMonthlyHours,
                    })}
                  </span>
                </div>

                <div className="w-full h-2 bg-slate-800 rounded-full overflow-hidden mb-2">
                  <div
                    className={`h-full rounded-full transition-all ${
                      profile.globalMonthlyStatus.status === 'underworked'
                        ? 'bg-amber-400'
                        : profile.globalMonthlyStatus.overtimeMonthlyHours > 0
                        ? 'bg-purple-400'
                        : 'bg-emerald-400'
                    }`}
                    style={{
                      width: `${Math.min(100, profile.globalMonthlyStatus.progressPercent)}%`,
                    }}
                  />
                </div>

                {profile.globalMonthlyStatus.status === 'underworked' ? (
                  <div className="flex items-start gap-2 text-[11px] font-semibold text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-xl p-2">
                    <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                    <span>
                      {t('worker.globalUnderworkedAlert', {
                        days: profile.globalMonthlyStatus.remainingWorkingDays,
                        hours: profile.globalMonthlyStatus.remainingHours,
                        worked: profile.globalMonthlyStatus.workedHours,
                        target: profile.globalMonthlyStatus.contractMonthlyHours,
                      })}
                    </span>
                  </div>
                ) : profile.globalMonthlyStatus.status === 'overworked' ? (
                  <div className="flex items-start gap-2 text-[11px] font-semibold text-purple-300 bg-purple-500/10 border border-purple-500/30 rounded-xl p-2">
                    <CheckCircle2 className="w-4 h-4 text-purple-400 shrink-0 mt-0.5" />
                    <span>
                      {t('worker.globalOverworkedAlert', {
                        hours: profile.globalMonthlyStatus.overtimeMonthlyHours,
                        worked: profile.globalMonthlyStatus.workedHours,
                        target: profile.globalMonthlyStatus.contractMonthlyHours,
                      })}
                    </span>
                  </div>
                ) : (
                  <div className="flex items-center justify-between text-[11px] text-slate-400">
                    <span>
                      {profile.globalMonthlyStatus.remainingHours > 0
                        ? t('worker.globalRemainingHours', {
                            hours: profile.globalMonthlyStatus.remainingHours,
                          })
                        : t('worker.globalCompletedBadge')}
                    </span>
                    <span>{profile.globalMonthlyStatus.progressPercent}%</span>
                  </div>
                )}
              </div>
            )}

            {/* Today's Leave / Training Banner or Upcoming Scheduled Leave Card */}
            {status.todayLeave && (() => {
              const tl = status.todayLeave;
              const label =
                tl.entryType === 'vacation'
                  ? `🌴 ${t('worker.leaveVacation')}`
                  : tl.entryType === 'sick'
                    ? `🏥 ${t('worker.leaveSick')}`
                    : `🎓 ${t('worker.leaveTraining')}`;
              const cardCls =
                tl.entryType === 'vacation'
                  ? 'bg-sky-950/60 border-sky-500/40 text-sky-200'
                  : tl.entryType === 'sick'
                    ? 'bg-rose-950/60 border-rose-500/40 text-rose-200'
                    : 'bg-indigo-950/60 border-indigo-500/40 text-indigo-200';
              return (
                <div className={`rounded-2xl p-3.5 mb-4 border shadow-md space-y-1 ${cardCls}`}>
                  <div className="text-xs font-bold flex items-center justify-between gap-2">
                    <span>{t('worker.todayLeaveBanner', { type: label })}</span>
                    {tl.hours > 0 && (
                      <span className="font-mono text-[11px] bg-slate-950/50 px-2 py-0.5 rounded-lg">
                        {t('worker.leaveCreditedHours', { hours: tl.hours })}
                      </span>
                    )}
                  </div>
                  {tl.note && <div className="text-[11px] opacity-85">{tl.note}</div>}
                </div>
              );
            })()}

            {!status.todayLeave && status.upcomingLeaves && status.upcomingLeaves.length > 0 && (
              <div className="rounded-2xl p-3 mb-4 bg-slate-900/80 border border-sky-500/30 text-xs space-y-1.5">
                <div className="font-bold text-sky-300 flex items-center gap-1.5 text-[11px] uppercase tracking-wider">
                  <Calendar className="w-3.5 h-3.5 text-sky-400" />
                  <span>{t('worker.upcomingLeaveTitle')}</span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {status.upcomingLeaves.slice(0, 4).map((item, idx) => (
                    <span
                      key={`${item.date}_${idx}`}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-slate-950 border border-slate-800 text-[11px] text-slate-200 font-mono"
                    >
                      <span>
                        {item.entryType === 'vacation' ? '🌴' : item.entryType === 'sick' ? '🏥' : '🎓'}
                      </span>
                      <span>{formatIsoToDisplayDate(item.date)}</span>
                      <span className="font-sans text-slate-400">
                        {item.entryType === 'vacation'
                          ? t('worker.leaveVacation')
                          : item.entryType === 'sick'
                            ? t('worker.leaveSick')
                            : t('worker.leaveTraining')}
                      </span>
                    </span>
                  ))}
                </div>
              </div>
            )}

            {/* Completed Shift Worked Hours Summary Banner (remains readable on main screen) */}
            {!status.isOnShift && completedShiftSummary && !showShiftCompleteModal && (
              <div className="bg-emerald-950/60 border border-emerald-500/40 rounded-2xl p-3.5 mb-4 flex items-start justify-between gap-2 shadow-md">
                <div className="flex items-start gap-2.5 text-xs text-emerald-100">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <div className="font-bold text-emerald-300">{t('worker.shiftCompleteTitle')}</div>
                    <div className="font-semibold leading-relaxed text-white">
                      {completedShiftSummary.text}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => saveCompletedShiftSummary(null)}
                  className="text-emerald-300 hover:text-white font-bold px-1.5 text-base leading-none"
                >
                  ×
                </button>
              </div>
            )}

            {/* Multi-Site Transit Resumed Notification Banner */}
            {transitBanner && (
              <div className="bg-cyan-950/70 border border-cyan-500/40 rounded-2xl p-3.5 mb-4 flex items-start justify-between gap-2 shadow-md">
                <div className="flex items-start gap-2.5 text-xs text-cyan-100">
                  <CheckCircle2 className="w-4 h-4 text-cyan-400 shrink-0 mt-0.5" />
                  <span className="font-semibold leading-relaxed">{transitBanner}</span>
                </div>
                <button
                  onClick={() => setTransitBanner(null)}
                  className="text-cyan-300 hover:text-white font-bold px-1.5 text-base leading-none"
                >
                  ×
                </button>
              </div>
            )}

            {/* Site Transition Standby Card (when strict-GPS worker exited Site A and may arrive at Site B) */}
            {!status.isOnShift && canAutoSwitchSites && status.lastExitedSiteName && (
              <div className="bg-cyan-950/40 border border-cyan-500/35 rounded-2xl p-3.5 mb-4 shadow-md">
                <div className="text-xs font-bold text-cyan-300 flex items-center gap-1.5 mb-1">
                  <Compass className="w-4 h-4 text-cyan-400 animate-spin" />
                  <span>{t('worker.transitStandbyTitle')}</span>
                </div>
                <p className="text-[11px] text-slate-300 leading-relaxed">
                  {t('worker.transitStandbyDesc', { site: status.lastExitedSiteName })}
                </p>
              </div>
            )}

            {/* Live Shift Timer Display */}
            <div className="text-center my-4 py-4 px-6 bg-slate-900/50 rounded-3xl border border-slate-800/50 shadow-inner">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                {status.isOnShift ? t('worker.shiftTimer') : t('worker.notOnShift')}
              </span>
              <div
                className={`text-5xl font-mono font-black tracking-tight mt-1 transition ${
                  status.isOnShift ? 'text-emerald-400 drop-shadow-md' : 'text-slate-600'
                }`}
              >
                {status.isOnShift ? formattedTimer : '00:00:00'}
              </div>
              {status.isOnShift && status.lastActionTime && (
                <div className="text-xs text-slate-400 mt-2 flex items-center justify-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-emerald-400" />
                  <span>
                    {t('worker.startedAt', {
                      time: new Date(status.lastActionTime).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      }),
                    })}
                  </span>
                </div>
              )}
              {status.isOnShift && profile.autoCloseShift && scheduledEndTime && (
                <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium bg-amber-500/15 text-amber-300 border border-amber-500/30 mt-2.5">
                  <AlertCircle className="w-3.5 h-3.5 text-amber-400" />
                  <span>
                    {t('worker.autoShiftScheduledEndBadge', {
                      time: new Date(scheduledEndTime).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      }),
                    })}
                  </span>
                </div>
              )}
            </div>

            {/* Giant Tactile Clock In / Out Buttons */}
            <div className="space-y-4 my-auto">
              {!status.isOnShift ? (
                /* CLOCK IN BUTTON with POCKET PROTECTION */
                <button
                  onClick={() => setShowClockInConfirm(true)}
                  disabled={isSubmittingAction}
                  className="w-full h-36 bg-gradient-to-br from-emerald-500 to-emerald-700 hover:from-emerald-400 hover:to-emerald-600 active:scale-[0.98] text-white font-black text-3xl rounded-3xl shadow-2xl shadow-emerald-950/60 flex flex-col items-center justify-center transition border-t border-emerald-400/30 group"
                >
                  <span className="tracking-wider flex items-center gap-2 group-hover:scale-105 transition transform">
                    {t('worker.clockIn')}
                  </span>
                  <span className="text-xs font-normal text-emerald-100/90 mt-1.5">
                    {t('worker.clockInSub')}
                  </span>
                </button>
              ) : (
                /* CLOCK OUT BUTTON with PROTECTION */
                <button
                  onClick={() => setShowClockOutConfirm(true)}
                  disabled={isSubmittingAction}
                  className="w-full h-36 bg-gradient-to-br from-rose-600 to-rose-800 hover:from-rose-500 hover:to-rose-700 active:scale-[0.98] text-white font-black text-3xl rounded-3xl shadow-2xl shadow-rose-950/60 flex flex-col items-center justify-center transition border-t border-rose-400/30 group"
                >
                  <span className="tracking-wider flex items-center gap-2 group-hover:scale-105 transition transform">
                    {t('worker.clockOut')}
                  </span>
                  <span className="text-xs font-normal text-rose-100/90 mt-1.5">
                    {t('worker.clockOutSub')}
                  </span>
                </button>
              )}
            </div>

            {/* Bottom info caption */}
            <div className="text-center text-[11px] text-slate-500 mt-4 flex items-center justify-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
              <span>{t('worker.offlineModeActive')}</span>
            </div>
          </div>
        )}

        {/* ================= TAB 2: MY HOURS & REPORTS ================= */}
        {activeTab === 'history' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <h2 className="text-base font-bold text-white flex items-center gap-2">
                <Calendar className="w-4 h-4 text-emerald-400" />
                {t('worker.tabHistory')}
              </h2>

              <div className="flex items-center gap-1.5">
                <a
                  href={`/api/worker/report/${encodeURIComponent(profile.empId)}/pdf?month=${encodeURIComponent(selectedMonth)}&lang=he`}
                  download={`Worker_${profile.empId}_${selectedMonth}.pdf`}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow transition"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>PDF</span>
                </a>
                <input
                  type="month"
                  value={selectedMonth}
                  onChange={(e) => setSelectedMonth(e.target.value)}
                  className="bg-slate-900 text-white text-xs px-3 py-1.5 rounded-xl border border-slate-700 font-medium"
                />
              </div>
            </div>

            {/* Global Contract Card on History Tab */}
            {profile.isGlobal && (reportGlobalStatus || (selectedMonth === currentMonthStr ? profile.globalMonthlyStatus : null)) && (() => {
              const gs = (reportGlobalStatus || profile.globalMonthlyStatus)!;
              return (
                <div
                  className={`rounded-2xl p-3.5 border shadow-md ${
                    gs.status === 'underworked'
                      ? 'bg-amber-950/50 border-amber-500/40'
                      : gs.status === 'overworked'
                      ? 'bg-purple-950/50 border-purple-500/40'
                      : 'bg-slate-900/80 border-slate-800'
                  }`}
                >
                  <div className="flex items-center justify-between text-xs mb-1.5">
                    <span className="font-bold text-slate-200 flex items-center gap-1.5">
                      <Clock className="w-3.5 h-3.5 text-indigo-400" />
                      {t('worker.globalContractCardTitle')}
                    </span>
                    <span className="font-mono font-bold text-indigo-300">
                      {t('worker.globalProgressLabel', {
                        worked: gs.workedHours,
                        target: gs.contractMonthlyHours,
                      })}
                    </span>
                  </div>

                  <div className="w-full h-2 bg-slate-800 rounded-full overflow-hidden mb-2">
                    <div
                      className={`h-full rounded-full transition-all ${
                        gs.status === 'underworked'
                          ? 'bg-amber-400'
                          : gs.overtimeMonthlyHours > 0
                          ? 'bg-purple-400'
                          : 'bg-emerald-400'
                      }`}
                      style={{
                        width: `${Math.min(100, gs.progressPercent)}%`,
                      }}
                    />
                  </div>

                  {gs.status === 'underworked' ? (
                    <div className="flex items-start gap-2 text-[11px] font-semibold text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-xl p-2">
                      <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                      <span>
                        {t('worker.globalUnderworkedAlert', {
                          days: gs.remainingWorkingDays,
                          hours: gs.remainingHours,
                          worked: gs.workedHours,
                          target: gs.contractMonthlyHours,
                        })}
                      </span>
                    </div>
                  ) : gs.status === 'overworked' ? (
                    <div className="flex items-start gap-2 text-[11px] font-semibold text-purple-300 bg-purple-500/10 border border-purple-500/30 rounded-xl p-2">
                      <CheckCircle2 className="w-4 h-4 text-purple-400 shrink-0 mt-0.5" />
                      <span>
                        {t('worker.globalOverworkedAlert', {
                          hours: gs.overtimeMonthlyHours,
                          worked: gs.workedHours,
                          target: gs.contractMonthlyHours,
                        })}
                      </span>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between text-[11px] text-slate-400">
                      <span>
                        {gs.remainingHours > 0
                          ? t('worker.globalRemainingHours', {
                              hours: gs.remainingHours,
                            })
                          : t('worker.globalCompletedBadge')}
                      </span>
                      <span>{gs.progressPercent}%</span>
                    </div>
                  )}
                </div>
              );
            })()}

            {/* Month Summary Cards */}
            {monthlySummary && (
              <div className="grid grid-cols-2 gap-2.5">
                <div className="bg-slate-900/80 p-3 rounded-2xl border border-slate-800">
                  <span className="text-[11px] font-semibold text-slate-400">
                    {t('worker.totalNet')}
                  </span>
                  <div className="text-2xl font-black text-emerald-400 mt-0.5">
                    {monthlySummary.totalNet} {t('admin.hourUnit')}
                  </div>
                </div>

                <div className="bg-slate-900/80 p-3 rounded-2xl border border-slate-800">
                  <span className="text-[11px] font-semibold text-slate-400">
                    {t('worker.nightHours')}
                  </span>
                  <div className="text-2xl font-black text-indigo-400 mt-0.5">
                    {monthlySummary.totalNight} {t('admin.hourUnit')}
                  </div>
                </div>

                <div className="bg-slate-900/80 p-3 rounded-2xl border border-slate-800">
                  <span className="text-[11px] font-semibold text-slate-400">
                    {t('worker.satHours')}
                  </span>
                  <div className="text-2xl font-black text-amber-400 mt-0.5">
                    {monthlySummary.totalSaturday} {t('admin.hourUnit')}
                  </div>
                </div>

                <div className="bg-slate-900/80 p-3 rounded-2xl border border-slate-800">
                  <span className="text-[11px] font-semibold text-slate-400">
                    {t('worker.overtime')}
                  </span>
                  <div className="text-2xl font-black text-purple-400 mt-0.5">
                    {monthlySummary.totalOvertime} {t('admin.hourUnit')}
                  </div>
                </div>
              </div>
            )}

            {/* Monthly Leave / Training Breakdown Pills */}
            {monthlySummary?.leaveSummary &&
              (monthlySummary.leaveSummary.vacationDays > 0 ||
                monthlySummary.leaveSummary.sickDays > 0 ||
                monthlySummary.leaveSummary.trainingDays > 0) && (
                <div className="flex flex-wrap gap-2 text-[11px]">
                  {monthlySummary.leaveSummary.vacationDays > 0 && (
                    <span className="px-2.5 py-1 rounded-xl bg-sky-500/15 border border-sky-500/35 text-sky-300 font-bold">
                      🌴 {t('worker.leaveVacation')}: {monthlySummary.leaveSummary.vacationDays} ({monthlySummary.leaveSummary.vacationHours} {t('admin.hourUnit')})
                    </span>
                  )}
                  {monthlySummary.leaveSummary.sickDays > 0 && (
                    <span className="px-2.5 py-1 rounded-xl bg-rose-500/15 border border-rose-500/35 text-rose-300 font-bold">
                      🏥 {t('worker.leaveSick')}: {monthlySummary.leaveSummary.sickDays} ({monthlySummary.leaveSummary.sickHours} {t('admin.hourUnit')})
                    </span>
                  )}
                  {monthlySummary.leaveSummary.trainingDays > 0 && (
                    <span className="px-2.5 py-1 rounded-xl bg-indigo-500/15 border border-indigo-500/35 text-indigo-300 font-bold">
                      🎓 {t('worker.leaveTraining')}: {monthlySummary.leaveSummary.trainingDays} ({monthlySummary.leaveSummary.trainingHours} {t('admin.hourUnit')})
                    </span>
                  )}
                </div>
              )}

            {/* Days list */}
            <div className="bg-slate-900/60 rounded-2xl border border-slate-800 overflow-hidden">
              <div className="px-3.5 py-2.5 bg-slate-800/40 border-b border-slate-800 flex justify-between text-[11px] font-semibold text-slate-400 uppercase">
                <span>{t('worker.date')}</span>
                <span>{t('worker.net')}</span>
              </div>

              {isLoadingReport ? (
                <div className="p-8 text-center text-xs text-slate-400">{t('worker.loadingData')}</div>
              ) : monthlyDays.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500">
                  {t('worker.noShiftsYet')}
                </div>
              ) : (
                <div className="divide-y divide-slate-800/60 max-h-60 overflow-y-auto">
                  {monthlyDays.map((d, idx) => {
                    const isLeave = isLeaveEntryType(d.entryType);
                    const rowClass =
                      d.entryType === 'vacation'
                        ? 'bg-sky-950/25 border-l-2 border-l-sky-500'
                        : d.entryType === 'sick'
                          ? 'bg-rose-950/25 border-l-2 border-l-rose-500'
                          : d.entryType === 'training'
                            ? 'bg-indigo-950/25 border-l-2 border-l-indigo-500'
                            : d.isCallout
                              ? 'bg-amber-950/20 border-l-2 border-l-amber-500'
                              : '';

                    return (
                    <div
                      key={`${d.date}_${d.entryType || 'shift'}_${d.sessionIndex || idx}`}
                      className={`px-3.5 py-2.5 flex justify-between items-center text-xs ${rowClass}`}
                    >
                      <div className="space-y-1">
                        <span className="font-mono text-slate-300 flex items-center gap-1.5 flex-wrap">
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                            {getDayOfWeek(d.date, i18n.language)}
                          </span>
                          <span>{formatIsoToDisplayDate(d.date)}</span>
                          {!isLeave && d.firstIn && d.lastOut && d.firstIn !== '—' && (
                            <span className="text-[11px] text-slate-400 font-mono">
                              ({d.firstIn}–{d.lastOut})
                            </span>
                          )}
                          {d.isManual && !isLeave && (
                            <span className="text-amber-400 font-bold" title={t('admin.manualShiftTooltip')}>*</span>
                          )}
                          {d.isPlannedFuture && (
                            <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 text-[10px] font-sans font-semibold">
                              📅 {t('worker.plannedBadge')}
                            </span>
                          )}
                        </span>
                        {isLeave && (
                          <div
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold border ${
                              d.entryType === 'vacation'
                                ? 'bg-sky-500/15 border-sky-500/35 text-sky-300'
                                : d.entryType === 'sick'
                                  ? 'bg-rose-500/15 border-rose-500/35 text-rose-300'
                                  : 'bg-indigo-500/15 border-indigo-500/35 text-indigo-300'
                            }`}
                          >
                            <span>
                              {d.entryType === 'vacation' ? '🌴' : d.entryType === 'sick' ? '🏥' : '🎓'}
                            </span>
                            <span>
                              {d.entryType === 'vacation'
                                ? t('worker.leaveVacation')
                                : d.entryType === 'sick'
                                  ? t('worker.leaveSick')
                                  : t('worker.leaveTraining')}
                            </span>
                          </div>
                        )}
                        {d.isCallout && (
                          <div className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-[10px] font-bold text-amber-300">
                            ⚡{' '}
                            {i18n.language?.startsWith('he')
                              ? `קריאה חוזרת #${d.sessionIndex || 2}`
                              : i18n.language?.startsWith('en')
                              ? `Call-out #${d.sessionIndex || 2}`
                              : `Повторный вызов #${d.sessionIndex || 2}`}
                          </div>
                        )}
                      </div>
                      <div className="text-right">
                        <span className="font-bold text-emerald-400">{d.netHours} {t('admin.hourUnit')}</span>
                        {d.overtimeHours > 0 && (
                          <span className="text-[10px] text-amber-400 font-mono block">
                            +{d.overtimeHours}{t('admin.hourUnit')} (125%/150%)
                          </span>
                        )}
                        {d.lunchDeducted > 0 && (
                          <span className="text-[10px] text-slate-500 block">
                            ({t('worker.lunch')} -{d.lunchDeducted}{t('admin.hourUnit')})
                          </span>
                        )}
                      </div>
                    </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {/* ================= TAB 3: NOTES & EXPENSES ================= */}
        {activeTab === 'notes' && (
          <form onSubmit={handleSaveNote} className="space-y-4">
            <div>
              <h2 className="text-base font-bold text-white flex items-center gap-2 mb-1">
                <FileText className="w-4 h-4 text-emerald-400" />
                {t('worker.notesTitle')}
              </h2>
              <p className="text-xs text-slate-400">
                {t('worker.notesSubtitle')}
              </p>
            </div>

            {noteStatusMessage && (
              <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 text-xs flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
                <span>{noteStatusMessage}</span>
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                {t('worker.notesLabel')}
              </label>
              <textarea
                value={noteText}
                onChange={(e) => setNoteText(e.target.value)}
                placeholder={t('worker.notePlaceholder')}
                rows={4}
                className="w-full bg-slate-900 border border-slate-700 rounded-2xl p-3 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500 transition"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5 flex items-center gap-1.5">
                <DollarSign className="w-3.5 h-3.5 text-amber-400" />
                {t('worker.expenseLabel')}
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={expenseAmount}
                onChange={(e) => setExpenseAmount(e.target.value)}
                placeholder="0.00"
                className="w-full bg-slate-900 border border-slate-700 rounded-2xl p-3 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500 font-mono transition"
              />
            </div>

            <button
              type="submit"
              disabled={isSubmittingNote || (!noteText && !expenseAmount)}
              className="w-full py-3.5 bg-emerald-600 hover:bg-emerald-500 active:scale-95 disabled:opacity-50 text-white font-bold text-sm rounded-2xl shadow-lg transition"
            >
              {isSubmittingNote ? t('worker.saving') : t('worker.saveNote')}
            </button>
          </form>
        )}
      </main>

      {/* PWA Add to Home Screen Quick Prompt (if deferredPrompt is ready and not standalone) */}
      {!isStandalone && deferredPrompt && (
        <div className="px-4 py-2 bg-indigo-950/60 border-t border-indigo-700/40 flex items-center justify-between text-xs text-indigo-200">
          <div className="flex items-center gap-2">
            <DownloadCloud className="w-4 h-4 text-indigo-400" />
            <span>{t('worker.installPwa')}</span>
          </div>
          <button
            onClick={handleInstallClick}
            className="px-3 py-1 bg-indigo-600 hover:bg-indigo-500 font-bold rounded-lg text-white transition text-[11px]"
          >
            {t('worker.installPwa')}
          </button>
        </div>
      )}

      {/* Modal with step-by-step instructions for iOS / Android */}
      <Modal
        isOpen={showInstallGuideModal}
        onClose={() => setShowInstallGuideModal(false)}
        title={t('worker.installPwaTitle')}
      >
        <div className="space-y-4 py-2">
          <div className="flex items-start gap-3 p-3.5 bg-slate-800/80 rounded-xl border border-slate-700">
            <div className="w-10 h-10 rounded-lg bg-emerald-500/20 flex items-center justify-center text-emerald-400 shrink-0 mt-0.5">
              {isIosDevice ? <Share2 className="w-5 h-5" /> : <Smartphone className="w-5 h-5" />}
            </div>
            <div className="text-sm font-medium text-slate-200 leading-relaxed">
              {isIosDevice ? t('worker.installIosStep') : t('worker.installAndroidStep')}
            </div>
          </div>

          <p className="text-xs text-slate-400 text-center">
            {t('worker.installPwaSubtitle')}
          </p>

          <button
            onClick={() => setShowInstallGuideModal(false)}
            className="w-full py-2.5 bg-emerald-600 hover:bg-emerald-500 active:scale-98 font-bold rounded-xl text-white transition text-sm shadow"
          >
            OK
          </button>
        </div>
      </Modal>

      {/* 1.5 Modal: Protection against accidental Clock In */}
      <Modal
        isOpen={showClockInConfirm}
        onClose={() => setShowClockInConfirm(false)}
        title={t('worker.confirmClockInTitle')}
      >
        <div className="py-2 text-center space-y-4">
          <div className="w-16 h-16 rounded-3xl bg-emerald-500/10 border border-emerald-500/30 mx-auto flex items-center justify-center text-emerald-400 shadow-lg shadow-emerald-500/10">
            <Clock className="w-8 h-8" />
          </div>

          <div>
            <h4 className="text-base font-bold text-white mb-1">
              {t('worker.confirmClockInTitle')}
            </h4>
            <p className="text-xs text-slate-400 max-w-xs mx-auto">
              {t('worker.confirmClockInDesc')}
            </p>
          </div>

          {/* Current Location / Geofence Status in Confirmation */}
          <div className="p-3 bg-slate-800/80 rounded-2xl border border-slate-700 flex items-center justify-between text-left">
            <div className="flex items-center gap-2 min-w-0">
              <MapPin
                className={`w-4 h-4 shrink-0 ${
                  profile.isMobile || geofenceEval?.isInside ? 'text-emerald-400' : 'text-amber-400'
                }`}
              />
              <span className="text-xs font-semibold text-slate-200 truncate">
                {profile.isMobile
                  ? t('worker.mobileWorker')
                  : geofenceEval?.targetName || t('worker.gpsActive')}
              </span>
            </div>
            <span className="text-xs font-mono font-bold text-emerald-400 shrink-0 ml-2">
              {new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
            </span>
          </div>

          <div className="pt-1">
            <SlideToConfirm
              label={t('worker.slideToClockIn')}
              hintText={t('worker.pocketProtectionHint')}
              variant="emerald"
              disabled={isSubmittingAction}
              isLoading={isSubmittingAction}
              onConfirm={() => handleClockAction('CLOCK_IN')}
            />
          </div>

          <button
            onClick={() => setShowClockInConfirm(false)}
            className="w-full py-2.5 px-4 bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold rounded-xl text-xs transition active:scale-95"
          >
            {t('worker.cancel')}
          </button>
        </div>
      </Modal>

      {/* 2. Modal: Protection against accidental Clock Out */}
      <Modal
        isOpen={showClockOutConfirm}
        onClose={() => setShowClockOutConfirm(false)}
        closeOnBackdrop={false}
        title={t('worker.confirmClockOutTitle')}
      >
        <div className="py-2 text-center space-y-4">
          <div className="w-16 h-16 rounded-3xl bg-rose-500/10 border border-rose-500/30 mx-auto flex items-center justify-center text-rose-400 shadow-lg shadow-rose-500/10">
            <AlertCircle className="w-8 h-8" />
          </div>

          <div>
            <h4 className="text-base font-bold text-white mb-1">
              {t('worker.confirmClockOutTitle')}
            </h4>
            <p className="text-xs text-slate-400 max-w-xs mx-auto">
              {t('worker.confirmClockOutDesc')}
            </p>
          </div>

          {/* Current Shift Summary in Confirmation */}
          <div className="p-3.5 bg-slate-800/80 rounded-2xl border border-slate-700 flex items-center justify-between text-left">
            <div>
              <span className="text-[10px] uppercase font-bold text-slate-400 block tracking-wider">
                {t('worker.shiftTimer')}
              </span>
              <span className="text-base font-mono font-black text-white">
                {formattedTimer}
              </span>
            </div>
            {status.lastActionTime && (
              <div className="text-right">
                <span className="text-[10px] uppercase font-bold text-slate-400 block tracking-wider">
                  {t('worker.shiftStart')}
                </span>
                <span className="text-xs font-mono font-bold text-emerald-400">
                  {new Date(status.lastActionTime).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
              </div>
            )}
          </div>

          <div className="pt-1">
            <SlideToConfirm
              label={t('worker.slideToClockOut')}
              hintText={t('worker.pocketProtectionHint')}
              variant="rose"
              disabled={isSubmittingAction}
              isLoading={isSubmittingAction}
              onConfirm={() => handleClockAction('CLOCK_OUT')}
            />
          </div>

          <button
            onClick={() => setShowClockOutConfirm(false)}
            className="w-full py-2.5 px-4 bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold rounded-xl text-xs transition active:scale-95"
          >
            {t('worker.cancel')}
          </button>
        </div>
      </Modal>

      {/* 3. Modal: Shift Complete Celebration & Summary */}
      <Modal
        isOpen={showShiftCompleteModal}
        onClose={closeShiftCompleteModal}
        closeOnBackdrop={false}
        title={t('worker.shiftCompleteTitle')}
      >
        <div className="py-3 text-center space-y-5">
          {/* Celebratory Glowing Badge */}
          <div className="relative mx-auto w-20 h-20">
            <div className="absolute inset-0 bg-emerald-500/20 blur-xl rounded-full" />
            <div className="relative w-20 h-20 rounded-3xl bg-gradient-to-tr from-emerald-500 to-teal-400 flex items-center justify-center text-slate-950 shadow-xl shadow-emerald-500/25">
              <CheckCircle2 className="w-10 h-10" />
            </div>
          </div>

          <div className="space-y-2">
            <h3 className="text-xl font-black text-white tracking-tight">
              {t('worker.shiftCompleteTitle')}
            </h3>
            <p className="text-sm font-semibold text-emerald-300 bg-emerald-950/60 border border-emerald-500/30 rounded-2xl py-3 px-4 inline-block shadow-inner leading-relaxed">
              {completedShiftSummary?.text}
            </p>
            {completedShiftSummary?.isCallout && (
              <div className="pt-1">
                <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-500/15 border border-amber-500/35 text-xs font-bold text-amber-300">
                  ⚡{' '}
                  {i18n.language?.startsWith('he')
                    ? `קריאה חוזרת #${completedShiftSummary.sessionIndex || 2}`
                    : i18n.language?.startsWith('en')
                    ? `Repeat Call-out #${completedShiftSummary.sessionIndex || 2}`
                    : `Повторный вызов #${completedShiftSummary.sessionIndex || 2}`}
                </span>
              </div>
            )}
          </div>

          {/* Shift Details Breakdown Card */}
          <div className="bg-slate-800/80 border border-slate-700/80 rounded-2xl p-4 text-left space-y-2.5 shadow-inner">
            <div className="flex justify-between items-center text-xs">
              <span className="text-slate-400">{t('worker.summaryEmployee')}</span>
              <span className="font-bold text-white">{profile.name}</span>
            </div>
            <div className="flex justify-between items-center text-xs">
              <span className="text-slate-400">{t('worker.summaryCompany')}</span>
              <span className="font-semibold text-emerald-300">{profile.companyName}</span>
            </div>
            <div className="flex justify-between items-center text-xs">
              <span className="text-slate-400">{t('worker.summaryEndTime')}</span>
              <span className="font-mono font-bold text-white">
                {new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
              </span>
            </div>
            <div className="flex justify-between items-center text-xs pt-1.5 border-t border-slate-700/60">
              <span className="text-slate-400">{t('worker.summaryStatus')}</span>
              <span className="inline-flex items-center gap-1 text-emerald-400 font-bold">
                <CheckCircle2 className="w-3.5 h-3.5" />
                {t('worker.summaryCompleted')}
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={closeShiftCompleteModal}
            className="w-full py-3.5 bg-emerald-600 hover:bg-emerald-500 active:scale-98 font-bold rounded-xl text-white transition text-sm shadow-lg shadow-emerald-600/30"
          >
            {t('worker.shiftCompleteOk')}
          </button>
        </div>
      </Modal>

      {/* 4. Modal: Auto-Close Shift Alert */}
      <Modal
        isOpen={showAutoCloseAlert}
        onClose={() => setShowAutoCloseAlert(false)}
        closeOnBackdrop={false}
        title={
          autoCloseReason === 'STRICT_GPS'
            ? t('worker.strictGpsShiftExitTitle')
            : t('worker.autoShiftCompletedTitle')
        }
      >
        <div className="py-3 text-center space-y-5">
          {/* Glowing Alarm Badge */}
          <div className="relative mx-auto w-20 h-20">
            <div
              className={`absolute inset-0 ${
                autoCloseReason === 'STRICT_GPS' ? 'bg-rose-500/20' : 'bg-amber-500/20'
              } blur-xl rounded-full`}
            />
            <div
              className={`relative w-20 h-20 rounded-3xl bg-gradient-to-tr ${
                autoCloseReason === 'STRICT_GPS'
                  ? 'from-rose-500 to-amber-500 shadow-rose-500/25'
                  : 'from-amber-500 to-amber-400 shadow-amber-500/25'
              } flex items-center justify-center text-white shadow-xl`}
            >
              {autoCloseReason === 'STRICT_GPS' ? (
                <MapPin className="w-10 h-10" />
              ) : (
                <Clock className="w-10 h-10 text-slate-950" />
              )}
            </div>
          </div>

          <div className="space-y-2">
            <h3 className="text-xl font-black text-white tracking-tight">
              {autoCloseReason === 'STRICT_GPS'
                ? t('worker.strictGpsShiftExitTitle')
                : t('worker.autoShiftCompletedTitle')}
            </h3>
            <p className="text-xs font-medium text-slate-300 bg-slate-800/80 border border-slate-700/80 rounded-2xl py-3 px-4 inline-block shadow-inner leading-relaxed">
              {autoCloseReason === 'STRICT_GPS'
                ? t('worker.strictGpsShiftExitDesc')
                : t('worker.autoShiftCompletedDesc')}
            </p>
          </div>

          {/* Shift Details Breakdown Card */}
          <div className="bg-slate-800/80 border border-slate-700/80 rounded-2xl p-4 text-left space-y-2.5 shadow-inner">
            <div className="flex justify-between items-center text-xs">
              <span className="text-slate-400">{t('worker.summaryEmployee')}</span>
              <span className="font-bold text-white">{profile.name}</span>
            </div>
            <div className="flex justify-between items-center text-xs">
              <span className="text-slate-400">{t('worker.summaryCompany')}</span>
              <span className="font-semibold text-emerald-300">{profile.companyName}</span>
            </div>
            <div className="flex justify-between items-center text-xs">
              <span className="text-slate-400">{t('worker.summaryEndTime')}</span>
              <span className="font-mono font-bold text-amber-300">
                {autoCloseReason !== 'STRICT_GPS' && scheduledEndTime
                  ? new Date(scheduledEndTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                  : new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
              </span>
            </div>
            <div className="flex justify-between items-center text-xs pt-1.5 border-t border-slate-700/60">
              <span className="text-slate-400">{t('worker.summaryStatus')}</span>
              <span
                className={`inline-flex items-center gap-1 font-bold ${
                  autoCloseReason === 'STRICT_GPS' ? 'text-rose-400' : 'text-amber-400'
                }`}
              >
                {autoCloseReason === 'STRICT_GPS' ? (
                  <MapPin className="w-3.5 h-3.5" />
                ) : (
                  <CheckCircle2 className="w-3.5 h-3.5" />
                )}
                {autoCloseReason === 'STRICT_GPS'
                  ? t('worker.strictGpsAutoClosedBadge')
                  : t('worker.summaryCompleted')}
              </span>
            </div>
            {completedShiftSummary && (
              <div className="text-xs text-slate-300 pt-1 font-medium text-center bg-slate-900/50 rounded-lg py-2 border border-slate-700/40">
                {completedShiftSummary.text}
              </div>
            )}
          </div>

          <button
            onClick={() => setShowAutoCloseAlert(false)}
            className={`w-full py-3.5 bg-gradient-to-r ${
              autoCloseReason === 'STRICT_GPS'
                ? 'from-rose-500 to-amber-500 hover:from-rose-400 hover:to-amber-400 text-white shadow-rose-500/25'
                : 'from-amber-500 to-amber-600 hover:from-amber-400 hover:to-amber-500 text-slate-950 shadow-amber-500/25'
            } active:scale-98 font-bold rounded-xl transition text-sm shadow-lg`}
          >
            {t('worker.shiftCompleteOk')}
          </button>
        </div>
      </Modal>

      {/* 5. Modal: First-Launch Personal Data & Encryption Consent */}
      <Modal
        isOpen={!hasPrivacyConsent && Boolean(profile)}
        onClose={() => {}}
        title={
          i18n.language?.startsWith('he')
            ? 'אבטחת מידע והגנת הפרטיות'
            : i18n.language?.startsWith('en')
            ? 'Data Privacy & Encryption Notice'
            : i18n.language?.startsWith('ar')
            ? 'حماية البيانات والخصوصية'
            : 'Защита персональных данных'
        }
      >
        <div className="py-2 space-y-4">
          {/* Language Switcher inside Consent Modal */}
          <div className="flex justify-center">
            <div className="inline-flex items-center gap-1 bg-slate-800 p-1 rounded-xl border border-slate-700/60">
              <Globe className="w-3.5 h-3.5 text-slate-400 ml-1 mr-0.5" />
              {(['ru', 'he', 'en', 'ar'] as const).map((lang) => (
                <button
                  key={lang}
                  type="button"
                  onClick={() => changeLanguage(lang)}
                  className={`px-2.5 py-0.5 text-xs font-bold rounded-lg transition ${
                    i18n.language === lang
                      ? 'bg-emerald-600 text-white shadow-sm'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {lang.toUpperCase()}
                </button>
              ))}
            </div>
          </div>

          <div className="w-14 h-14 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 mx-auto flex items-center justify-center text-emerald-400 shadow-lg shadow-emerald-500/10">
            <Lock className="w-7 h-7" />
          </div>

          <div className="space-y-3 text-xs text-slate-300 leading-relaxed">
            <p className="text-center font-semibold text-white text-sm">
              {i18n.language?.startsWith('he')
                ? `שלום, ${profile.name}!`
                : i18n.language?.startsWith('en')
                ? `Welcome, ${profile.name}!`
                : i18n.language?.startsWith('ar')
                ? `مرحباً، ${profile.name}!`
                : `Здравствуйте, ${profile.name}!`}
            </p>

            <div className="p-3.5 bg-slate-800/80 border border-slate-700/80 rounded-2xl space-y-2.5">
              <p>
                {i18n.language?.startsWith('he')
                  ? 'בעת החיבור והשימוש במערכת TickWork, הנתונים האישיים שלך (שם, מזהה עובד, מספר טלפון, שעות עבודה ומיקום GPS בעת דיווח כניסה/יציאה) מעובדים ונשמרים במסד הנתונים לצורך תיעוד משמרות וחישוב שכר בלבד.'
                  : i18n.language?.startsWith('en')
                  ? 'By connecting and using the TickWork system, your personal data (name, employee ID, phone number, work hours, and GPS coordinates during shift check-in/out) is processed and stored in the database solely for attendance tracking and payroll calculation.'
                  : i18n.language?.startsWith('ar')
                  ? 'عند الاتصال واستخدام نظام TickWork، تتم معالجة بياناتك الشخصية (الاسم، معرف الموظف، رقم الهاتف، ساعات العمل، وإحداثيات GPS عند تسجيل الدخول/الخروج) وتخزينها في قاعدة البيانات لغرض تتبع الدوام وحساب الرواتب فقط.'
                  : 'Подключаясь к системе TickWork, вы даёте согласие на обработку и хранение ваших персональных данных (имя, табельный ID, номер телефона, отработанные часы и геолокация в момент отметки смены) в базе данных исключительно для учёта рабочего времени и расчёта зарплаты.'}
              </p>

              <div className="p-2.5 rounded-xl bg-emerald-950/60 border border-emerald-500/30 flex items-start gap-2.5 text-emerald-200">
                <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                <span className="text-[11px] font-medium">
                  {i18n.language?.startsWith('he')
                    ? 'המזהה האישי (ID) ומספר הטלפון שלך נשמרים במסד הנתונים בצורה מוצפנת (AES-256) ואינם מועברים לעולם לצדדים שלישיים.'
                    : i18n.language?.startsWith('en')
                    ? 'Your personal ID and phone number are stored in the database in encrypted form (AES-256) and are never shared with third parties.'
                    : i18n.language?.startsWith('ar')
                    ? 'يتم تخزين معرفك الشخصي (ID) ورقم هاتفك في قاعدة البيانات بشكل مشفر (AES-256) ولا تتم مشاركتها أبداً مع أي طرف ثالث.'
                    : 'Ваш персональный ID и номер телефона хранятся в базе данных в зашифрованном виде (AES-256) и никогда не передаются третьим лицам.'}
                </span>
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={handleAcceptPrivacyConsent}
            disabled={isAcceptingConsent}
            className="w-full py-3.5 bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-400 hover:to-teal-400 active:scale-98 text-slate-950 font-black rounded-xl text-sm shadow-lg shadow-emerald-500/25 flex items-center justify-center gap-2 transition"
          >
            <ShieldCheck className="w-4 h-4" />
            <span>
              {i18n.language?.startsWith('he')
                ? 'אני מסכים/ה, המשך לעבודה'
                : i18n.language?.startsWith('en')
                ? 'I Agree & Continue'
                : i18n.language?.startsWith('ar')
                ? 'أوافق وأتابع'
                : 'Согласен, продолжить'}
            </span>
          </button>
        </div>
      </Modal>

      {/* Bottom Sticky Tab Navigation */}
      <nav className="fixed bottom-0 left-0 right-0 max-w-md mx-auto bg-slate-900/90 backdrop-blur border-t border-slate-800 p-2 flex justify-around z-30">
        <button
          onClick={() => setActiveTab('clock')}
          className={`flex flex-col items-center py-1 px-4 rounded-xl transition ${
            activeTab === 'clock'
              ? 'text-emerald-400 font-bold'
              : 'text-slate-400 hover:text-slate-200 font-medium'
          }`}
        >
          <Clock className="w-5 h-5 mb-0.5" />
          <span className="text-[11px]">{t('worker.tabClock')}</span>
        </button>

        <button
          onClick={() => setActiveTab('history')}
          className={`flex flex-col items-center py-1 px-4 rounded-xl transition ${
            activeTab === 'history'
              ? 'text-emerald-400 font-bold'
              : 'text-slate-400 hover:text-slate-200 font-medium'
          }`}
        >
          <Calendar className="w-5 h-5 mb-0.5" />
          <span className="text-[11px]">{t('worker.tabHistory')}</span>
        </button>

        <button
          onClick={() => setActiveTab('notes')}
          className={`flex flex-col items-center py-1 px-4 rounded-xl transition ${
            activeTab === 'notes'
              ? 'text-emerald-400 font-bold'
              : 'text-slate-400 hover:text-slate-200 font-medium'
          }`}
        >
          <FileText className="w-5 h-5 mb-0.5" />
          <span className="text-[11px]">{t('worker.tabNotes')}</span>
        </button>
      </nav>
    </div>
  );
}
