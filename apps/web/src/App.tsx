import React, { useState, useEffect, lazy, Suspense } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { Smartphone, ArrowRight, QrCode, Home, Lock, Loader2, AlertTriangle, RefreshCw } from 'lucide-react';

const MarketingPage = lazy(() =>
  import('./routes/marketing/MarketingPage').then((m) => ({ default: m.MarketingPage }))
);
const PresentationPage = lazy(() =>
  import('./routes/marketing/PresentationPage').then((m) => ({ default: m.PresentationPage }))
);
const LoginPage = lazy(() =>
  import('./routes/auth/LoginPage').then((m) => ({ default: m.LoginPage }))
);
const OwnerDashboard = lazy(() =>
  import('./routes/owner/OwnerDashboard').then((m) => ({ default: m.OwnerDashboard }))
);
const ClientDashboard = lazy(() =>
  import('./routes/client/ClientDashboard').then((m) => ({ default: m.ClientDashboard }))
);
const WorkerAppPage = lazy(() =>
  import('./routes/worker/WorkerAppPage').then((m) => ({ default: m.WorkerAppPage }))
);

function RouteLoadingFallback() {
  return (
    <div className="min-h-screen bg-slate-950 text-slate-200 flex items-center justify-center p-6">
      <div className="flex flex-col items-center gap-3">
        <Loader2 className="w-8 h-8 text-emerald-400 animate-spin" />
        <span className="text-xs font-semibold text-slate-400">WorkTime...</span>
      </div>
    </div>
  );
}

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean; message: string }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, message: error?.message || 'Unexpected application error' };
  }

  componentDidCatch(error: Error) {
    console.error('[AppErrorBoundary]', error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-slate-950 text-white flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-slate-900 border border-rose-500/30 rounded-2xl p-6 text-center space-y-4 shadow-2xl">
            <div className="w-12 h-12 rounded-2xl bg-rose-500/15 border border-rose-500/30 mx-auto flex items-center justify-center text-rose-400">
              <AlertTriangle className="w-6 h-6" />
            </div>
            <h2 className="text-lg font-bold">Произошла ошибка интерфейса</h2>
            <p className="text-xs text-slate-400 break-words">{this.state.message}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="w-full py-2.5 px-4 bg-emerald-600 hover:bg-emerald-500 text-white font-bold rounded-xl text-sm flex items-center justify-center gap-2 transition"
            >
              <RefreshCw className="w-4 h-4" />
              <span>Обновить страницу</span>
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function StandaloneWorkerEntry() {
  const [empIdInput, setEmpIdInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  useEffect(() => {
    const queryEmpId = searchParams.get('empId')?.trim();
    if (queryEmpId) {
      try {
        localStorage.setItem('worktime_last_worker_empid', queryEmpId);
      } catch {}
      navigate(`/w/${queryEmpId}`, { replace: true });
    }
  }, [searchParams, navigate]);

  const handleGo = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanId = empIdInput.trim();
    if (!cleanId) {
      setError('Введите ID сотрудника или отсканируйте QR-код');
      return;
    }
    // If user pasted a full URL like https://worktime-nu.vercel.app/w/EMP_123
    const match = cleanId.match(/\/w\/([a-zA-Z0-9_-]+)/);
    const finalId = (match && match[1]) ? match[1] : cleanId;

    try {
      localStorage.setItem('worktime_last_worker_empid', finalId);
    } catch {}

    navigate(`/w/${finalId}`, { replace: true });
  };

  return (
    <div className="min-h-screen max-w-md mx-auto flex flex-col justify-between bg-slate-950 text-white p-6 antialiased select-none">
      {/* Top navigation bar */}
      <div className="flex items-center justify-between w-full pt-2 pb-2">
        <button
          type="button"
          onClick={() => navigate('/')}
          className="text-xs text-slate-400 hover:text-white flex items-center gap-1.5 transition py-1.5 px-3 rounded-xl bg-slate-900 border border-slate-800"
        >
          <Home className="w-3.5 h-3.5 text-emerald-400" />
          <span>На главную</span>
        </button>
        <button
          type="button"
          onClick={() => navigate('/login')}
          className="text-xs text-emerald-400 hover:text-emerald-300 flex items-center gap-1.5 transition py-1.5 px-3 rounded-xl bg-emerald-500/10 border border-emerald-500/20 font-semibold"
        >
          <Lock className="w-3.5 h-3.5" />
          <span>Вход руководителя</span>
        </button>
      </div>

      <div className="pt-4 flex flex-col items-center text-center">
        <div className="w-16 h-16 rounded-2xl bg-emerald-500/20 border border-emerald-500/30 flex items-center justify-center text-emerald-400 mb-5 shadow-lg shadow-emerald-500/10">
          <Smartphone className="w-8 h-8" />
        </div>

        <h1 className="text-2xl font-black tracking-tight mb-2">WorkTime</h1>
        <p className="text-sm text-slate-400 mb-8 max-w-xs">
          Приложение учёта рабочего времени сотрудника.
        </p>

        <form onSubmit={handleGo} className="w-full space-y-4">
          <div className="text-left">
            <label className="block text-xs font-semibold text-slate-300 mb-1.5 uppercase tracking-wider">
              ID или персональная ссылка
            </label>
            <input
              type="text"
              value={empIdInput}
              onChange={(e) => {
                setEmpIdInput(e.target.value);
                setError(null);
              }}
              placeholder="Например: EMP_... или ссылка"
              className="w-full bg-slate-900 border border-slate-700 rounded-xl px-4 py-3.5 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 transition font-mono"
              autoFocus
            />
          </div>

          {error && (
            <p className="text-xs text-rose-400 bg-rose-500/10 border border-rose-500/20 rounded-lg p-2.5">
              {error}
            </p>
          )}

          <button
            type="submit"
            className="w-full py-3.5 bg-emerald-600 hover:bg-emerald-500 active:scale-98 font-bold rounded-xl text-white transition text-sm shadow-lg shadow-emerald-600/30 flex items-center justify-center gap-2"
          >
            <span>Войти в табель смен</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </form>

        <div className="mt-8 p-4 rounded-xl bg-slate-900/60 border border-slate-800 text-xs text-slate-400 text-left flex items-start gap-3">
          <QrCode className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
          <div>
            <div className="font-semibold text-slate-200 mb-0.5">Вход по QR-коду</div>
            Отсканируйте ваш персональный QR-код с экрана руководителя камерой телефона — приложение откроется автоматически и сохранит ваш профиль.
          </div>
        </div>
      </div>

      <div className="pt-6 border-t border-slate-900 flex flex-col gap-3 text-center">
        <button
          type="button"
          onClick={() => navigate('/login')}
          className="w-full py-3 px-4 bg-slate-900 hover:bg-slate-800 active:scale-98 text-slate-200 hover:text-white rounded-xl text-xs font-bold border border-slate-800 flex items-center justify-center gap-2 transition shadow-sm"
        >
          <Lock className="w-4 h-4 text-emerald-400" />
          <span>Вход для руководителя компании / бригадира →</span>
        </button>
        <button
          type="button"
          onClick={() => navigate('/')}
          className="text-xs text-slate-400 hover:text-emerald-400 transition py-1 flex items-center justify-center gap-1"
        >
          <Home className="w-3.5 h-3.5" />
          <span>Вернуться на главную страницу сайта</span>
        </button>
      </div>
    </div>
  );
}

function RootRedirect() {
  const isStandalone =
    typeof window !== 'undefined' &&
    (window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as any).standalone === true ||
      document.referrer.includes('android-app://'));

  const isMobileScreen = typeof window !== 'undefined' && window.innerWidth < 768;

  const savedWorkerEmpId =
    typeof window !== 'undefined' ? localStorage.getItem('worktime_last_worker_empid') : null;

  // 1. If running as installed standalone PWA on mobile and worker ID is known:
  if (isStandalone && isMobileScreen && savedWorkerEmpId) {
    return <Navigate to={`/w/${savedWorkerEmpId}`} replace />;
  }

  // 2. In all other cases (including desktop PWA, or when clicking "Вернуться на главную"):
  // Always render the marketing home page so the user is never trapped:
  return <MarketingPage />;
}

export function App() {
  return (
    <AppErrorBoundary>
      <BrowserRouter>
        <Suspense fallback={<RouteLoadingFallback />}>
          <Routes>
            <Route path="/" element={<RootRedirect />} />
            <Route path="/presentation" element={<PresentationPage />} />
            <Route path="/worker" element={<StandaloneWorkerEntry />} />
            <Route path="/login" element={<LoginPage />} />
            <Route path="/owner/*" element={<OwnerDashboard />} />
            <Route path="/app/*" element={<ClientDashboard />} />
            <Route path="/w/:empId" element={<WorkerAppPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </BrowserRouter>
    </AppErrorBoundary>
  );
}

export default App;
