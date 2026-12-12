import { useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from '../../lib/api';
import { Modal } from '../../components/ui/Modal';
import { DatePicker } from '../../components/ui/DatePicker';
import {
  formatIsoToDisplayDate,
  addDays,
  getDayOfWeek,
  getJerusalemParts,
  localizeSystemNote,
  isSystemGpsNote,
  isLeaveEntryType,
} from '@timetracker/shared';
import {
  Download,
  FileSpreadsheet,
  Clock,
  PlusCircle,
  Moon,
  Sun,
  Loader2,
  Edit2,
  Trash2,
  User,
  Calendar,
  CalendarCheck,
  AlertTriangle,
  CalendarPlus,
} from 'lucide-react';
import { LeaveEntryModal, EditingLeaveEntry } from '../../components/LeaveEntryModal';

const HOUR_OPTIONS = Array.from({ length: 24 }).map((_, i) => String(i).padStart(2, '0'));
const MINUTE_OPTIONS = Array.from({ length: 60 }).map((_, i) => String(i).padStart(2, '0'));

export function ClientHoursTab() {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const [startDate, setStartDate] = useState(() => {
    const parts = getJerusalemParts(new Date());
    return `${parts.dateStr.slice(0, 7)}-01`;
  });
  const [endDate, setEndDate] = useState(() => {
    const parts = getJerusalemParts(new Date());
    const ym = parts.dateStr.slice(0, 7);
    const daysInMonth = new Date(Date.UTC(parts.year, parts.month, 0)).getUTCDate();
    return `${ym}-${String(daysInMonth).padStart(2, '0')}`;
  });
  const [selectedEmpId, setSelectedEmpId] = useState<string>('');

  const [isQuickOpen, setIsQuickOpen] = useState(false);
  const [isManualOpen, setIsManualOpen] = useState(false);
  const [isLeaveModalOpen, setIsLeaveModalOpen] = useState(false);
  const [editingLeave, setEditingLeave] = useState<EditingLeaveEntry | null>(null);
  const [editingShift, setEditingShift] = useState<any | null>(null);
  const [deleteConfirmShift, setDeleteConfirmShift] = useState<any | null>(null);

  // Forms
  const [quickForm, setQuickForm] = useState({ empId: '', action: 'CLOCK_IN' });
  const [manualEmpId, setManualEmpId] = useState('');
  const [manualShiftDate, setManualShiftDate] = useState(
    () => getJerusalemParts(new Date()).dateStr
  );
  const [manualStartTime, setManualStartTime] = useState('08:00');
  const [manualEndTime, setManualEndTime] = useState('17:00');
  const [manualNotes, setManualNotes] = useState('');
  const [isNextDay, setIsNextDay] = useState(false);

  // Queries
  const { data, isLoading } = useQuery({
    queryKey: ['client-hours', startDate, endDate, selectedEmpId],
    queryFn: () =>
      apiRequest<{ hours: any[]; clientName: string; globalSummaries?: any[] }>(
        `/api/client/hours?startDate=${startDate}&endDate=${endDate}${selectedEmpId ? `&empId=${encodeURIComponent(selectedEmpId)}` : ''}`
      ),
  });

  const { data: empData } = useQuery({
    queryKey: ['client-employees'],
    queryFn: () => apiRequest<{ employees: any[] }>('/api/client/employees'),
  });

  // Mutations
  const quickMutation = useMutation({
    mutationFn: (body: any) =>
      apiRequest('/api/client/logs/quick', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['client-hours'] });
      queryClient.invalidateQueries({ queryKey: ['client-employees'] });
      queryClient.invalidateQueries({ queryKey: ['client-logs-recent'] });
      setIsQuickOpen(false);
    },
  });

  const manualMutation = useMutation({
    mutationFn: (body: any) =>
      apiRequest('/api/client/logs/manual', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['client-hours'] });
      queryClient.invalidateQueries({ queryKey: ['client-employees'] });
      queryClient.invalidateQueries({ queryKey: ['client-logs-recent'] });
      setIsManualOpen(false);
      setEditingShift(null);
    },
  });

  const editMutation = useMutation({
    mutationFn: (body: any) =>
      apiRequest('/api/client/logs/manual', { method: 'PUT', body: JSON.stringify(body) }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['client-hours'] });
      queryClient.invalidateQueries({ queryKey: ['client-employees'] });
      queryClient.invalidateQueries({ queryKey: ['client-logs-recent'] });
      setIsManualOpen(false);
      setEditingShift(null);
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (body: any) =>
      apiRequest('/api/client/logs/manual', { method: 'DELETE', body: JSON.stringify(body) }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['client-hours'] });
      queryClient.invalidateQueries({ queryKey: ['client-employees'] });
      queryClient.invalidateQueries({ queryKey: ['client-logs-recent'] });
      setDeleteConfirmShift(null);
    },
  });

  const hoursList = data?.hours || [];
  const globalSummaries = data?.globalSummaries || [];
  const employees = empData?.employees || [];

  // Summary statistics
  const totalNet = hoursList.reduce((acc, h) => acc + (h.netHours || 0), 0);
  const totalNight = hoursList.reduce((acc, h) => acc + (h.nightHours || 0), 0);
  const totalSaturday = hoursList.reduce((acc, h) => acc + (h.saturdayHours || 0), 0);
  const totalOvertime = hoursList.reduce((acc, h) => acc + (h.overtimeHours || 0), 0);
  const totalOvertime125 = hoursList.reduce(
    (acc, h) => acc + (h.overtime125Hours ?? Math.min(2, h.overtimeHours || 0)),
    0
  );
  const totalOvertime150 = hoursList.reduce(
    (acc, h) =>
      acc +
      (h.overtime150Hours ??
        Math.max(0, (h.overtimeHours || 0) - Math.min(2, h.overtimeHours || 0))),
    0
  );

  // Month options list (current month + past 23 months, like in Worker App)
  const monthOptions = useMemo(() => {
    const parts = getJerusalemParts(new Date());
    const langTag = i18n.language?.startsWith('he')
      ? 'he-IL'
      : i18n.language?.startsWith('ar')
        ? 'ar-IL'
        : i18n.language?.startsWith('ru')
          ? 'ru-RU'
          : 'en-US';
    const formatter = new Intl.DateTimeFormat(langTag, {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    });

    const list: Array<{ ym: string; start: string; end: string; label: string }> = [];
    for (let offset = 0; offset < 24; offset++) {
      const d = new Date(Date.UTC(parts.year, parts.month - 1 - offset, 1));
      const y = d.getUTCFullYear();
      const m = d.getUTCMonth() + 1;
      const ym = `${y}-${String(m).padStart(2, '0')}`;
      const daysInM = new Date(Date.UTC(y, m, 0)).getUTCDate();
      const rawLabel = formatter.format(d);
      const label = rawLabel.charAt(0).toUpperCase() + rawLabel.slice(1);
      list.push({
        ym,
        start: `${ym}-01`,
        end: `${ym}-${String(daysInM).padStart(2, '0')}`,
        label,
      });
    }
    return list;
  }, [i18n.language]);

  const selectedMonthYm = useMemo(() => {
    const found = monthOptions.find((m) => m.start === startDate && m.end === endDate);
    return found ? found.ym : '';
  }, [monthOptions, startDate, endDate]);

  const handleSelectMonth = (ym: string) => {
    const found = monthOptions.find((m) => m.ym === ym);
    if (found) {
      setStartDate(found.start);
      setEndDate(found.end);
    }
  };

  // Quick date presets (in Asia/Jerusalem calendar)
  const handleThisMonth = () => {
    const parts = getJerusalemParts(new Date());
    const ym = parts.dateStr.slice(0, 7);
    const daysInMonth = new Date(Date.UTC(parts.year, parts.month, 0)).getUTCDate();
    setStartDate(`${ym}-01`);
    setEndDate(`${ym}-${String(daysInMonth).padStart(2, '0')}`);
  };

  const handleLastMonth = () => {
    const parts = getJerusalemParts(new Date());
    const prevYear = parts.month === 1 ? parts.year - 1 : parts.year;
    const prevMonth = parts.month === 1 ? 12 : parts.month - 1;
    const ym = `${prevYear}-${String(prevMonth).padStart(2, '0')}`;
    const daysInMonth = new Date(Date.UTC(prevYear, prevMonth, 0)).getUTCDate();
    setStartDate(`${ym}-01`);
    setEndDate(`${ym}-${String(daysInMonth).padStart(2, '0')}`);
  };

  const handleToday = () => {
    const today = getJerusalemParts(new Date()).dateStr;
    setStartDate(today);
    setEndDate(today);
  };

  const [reportLang, setReportLang] = useState<'he' | 'ru' | 'en'>('he');

  // Download PDF
  const handleDownloadPdf = async (customLang?: string) => {
    try {
      const lang = customLang || reportLang || 'he';
      const empParam = selectedEmpId ? `&empId=${encodeURIComponent(selectedEmpId)}` : '';
      const blob = await apiRequest<Blob>(
        `/api/client/reports/pdf?startDate=${startDate}&endDate=${endDate}&lang=${encodeURIComponent(lang)}${empParam}`
      );
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const currentEmp = selectedEmpId ? employees.find((e: any) => e.empId === selectedEmpId) : null;
      const empSuffix = currentEmp ? `_${currentEmp.name.replace(/\s+/g, '_')}` : '';
      a.download = `Timesheet_${startDate}_${endDate}${empSuffix}.pdf`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.URL.revokeObjectURL(url);
    } catch (err: any) {
      alert(t('admin.downloadErrorPdf') + err.message);
    }
  };

  // Download CSV
  const handleDownloadCsv = async (customLang?: string) => {
    try {
      const lang = customLang || reportLang || 'he';
      const empParam = selectedEmpId ? `&empId=${encodeURIComponent(selectedEmpId)}` : '';
      const blob = await apiRequest<Blob>(
        `/api/client/reports/csv?startDate=${startDate}&endDate=${endDate}&lang=${encodeURIComponent(lang)}${empParam}`
      );
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const currentEmp = selectedEmpId ? employees.find((e: any) => e.empId === selectedEmpId) : null;
      const empSuffix = currentEmp ? `_${currentEmp.name.replace(/\s+/g, '_')}` : '';
      a.download = `Timesheet_${startDate}_${endDate}${empSuffix}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.URL.revokeObjectURL(url);
    } catch (err: any) {
      alert(t('admin.downloadErrorCsv') + err.message);
    }
  };

  return (
    <div className="space-y-6">
      {/* 1. Header & Filters */}
      <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4">
        <div>
          <h2 className="text-xl font-bold text-white flex items-center gap-2">
            <Clock className="w-5 h-5 text-emerald-400" />
            {t('admin.timesheetTitle')}
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            {t('admin.timesheetSubtitle')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Month Dropdown Selector (Current & Past Months) */}
          <div className="flex items-center gap-1.5 bg-slate-900 border border-emerald-500/40 hover:border-emerald-500/70 p-1.5 rounded-xl text-xs shadow-sm transition">
            <Calendar className="w-3.5 h-3.5 text-emerald-400 ml-1 shrink-0" />
            <select
              value={selectedMonthYm}
              onChange={(e) => handleSelectMonth(e.target.value)}
              aria-label={t('admin.selectMonthLabel')}
              className="bg-transparent text-white text-xs font-bold focus:outline-none cursor-pointer pr-2"
            >
              {!selectedMonthYm && (
                <option value="" className="bg-slate-900 text-slate-300">
                  {t('admin.customPeriodOption')}
                </option>
              )}
              {monthOptions.map((m) => (
                <option key={m.ym} value={m.ym} className="bg-slate-900 text-slate-200">
                  {m.label}
                </option>
              ))}
            </select>
          </div>

          {/* Quick Period Presets */}
          <div className="flex items-center gap-1 bg-slate-900 border border-slate-800 p-1 rounded-xl text-xs font-semibold shadow-sm">
            <button
              type="button"
              onClick={handleThisMonth}
              className="px-2.5 py-1 rounded-lg text-slate-300 hover:text-white hover:bg-slate-800 transition"
            >
              {t('admin.thisMonth')}
            </button>
            <button
              type="button"
              onClick={handleLastMonth}
              className="px-2.5 py-1 rounded-lg text-slate-300 hover:text-white hover:bg-slate-800 transition"
            >
              {t('admin.lastMonth')}
            </button>
            <button
              type="button"
              onClick={handleToday}
              className="px-2.5 py-1 rounded-lg text-slate-300 hover:text-white hover:bg-slate-800 transition"
            >
              {t('admin.today')}
            </button>
          </div>

          {/* Explicit Date Inputs (From / To) */}
          <div className="flex items-center gap-2 bg-slate-900 border border-slate-800 p-1.5 rounded-xl text-xs shadow-sm">
            <div className="flex items-center gap-1.5 px-1">
              <span className="text-slate-400 font-semibold">{t('admin.dateFrom')}:</span>
              <DatePicker compact value={startDate} onChange={setStartDate} />
            </div>
            <span className="text-slate-600 font-bold">—</span>
            <div className="flex items-center gap-1.5 px-1">
              <span className="text-slate-400 font-semibold">{t('admin.dateTo')}:</span>
              <DatePicker compact value={endDate} onChange={setEndDate} />
            </div>
          </div>

          {/* Employee Filter */}
          <div className="flex items-center gap-1.5 bg-slate-900 border border-slate-800 p-1.5 rounded-xl text-xs shadow-sm">
            <User className="w-3.5 h-3.5 text-slate-400 ml-1 shrink-0" />
            <select
              value={selectedEmpId}
              onChange={(e) => setSelectedEmpId(e.target.value)}
              className="bg-transparent text-slate-200 text-xs font-semibold focus:outline-none cursor-pointer pr-2"
            >
              <option value="" className="bg-slate-900 text-slate-200">
                {t('admin.allEmployees')}
              </option>
              {employees.map((emp: any) => (
                <option key={emp.empId} value={emp.empId} className="bg-slate-900 text-slate-200">
                  {emp.name} ({emp.empId})
                </option>
              ))}
            </select>
          </div>

          {/* Quick Actions */}
          <button
            type="button"
            onClick={() => {
              setQuickForm({ empId: employees[0]?.empId || '', action: 'CLOCK_IN' });
              setIsQuickOpen(true);
            }}
            className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-white rounded-xl text-xs font-semibold flex items-center gap-1.5 transition border border-slate-700"
          >
            <Clock className="w-3.5 h-3.5 text-emerald-400" />
            {t('admin.quickActionBtn')}
          </button>

          <button
            type="button"
            onClick={() => {
              setEditingShift(null);
              setManualEmpId(selectedEmpId || employees[0]?.empId || '');
              setManualShiftDate(startDate || new Date().toISOString().slice(0, 10));
              setManualStartTime('08:00');
              setManualEndTime('17:00');
              setManualNotes('');
              setIsNextDay(false);
              setIsManualOpen(true);
            }}
            className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-white rounded-xl text-xs font-semibold flex items-center gap-1.5 transition border border-slate-700"
          >
            <PlusCircle className="w-3.5 h-3.5 text-emerald-400" />
            {t('admin.addManualShift')}
          </button>

          <button
            type="button"
            onClick={() => {
              setEditingLeave(null);
              setIsLeaveModalOpen(true);
            }}
            className="px-3 py-1.5 bg-sky-600/20 hover:bg-sky-600/30 text-sky-300 rounded-xl text-xs font-bold flex items-center gap-1.5 transition border border-sky-500/40"
          >
            <CalendarPlus className="w-3.5 h-3.5 text-sky-400" />
            <span>{t('admin.leaveManualBtn')}</span>
          </button>

          {/* Export Language Selector + CSV / PDF Buttons */}
          <div className="flex items-center gap-1 bg-slate-900 border border-slate-800 p-1 rounded-xl text-[11px] font-bold">
            {(
              [
                { code: 'he', label: 'עב' },
                { code: 'ru', label: 'RU' },
                { code: 'en', label: 'EN' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.code}
                type="button"
                onClick={() => setReportLang(opt.code)}
                className={`px-2 py-0.5 rounded-lg transition ${
                  reportLang === opt.code
                    ? 'bg-emerald-600 text-white shadow-sm'
                    : 'text-slate-400 hover:text-white'
                }`}
                title={`Report language: ${opt.label}`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => handleDownloadCsv(reportLang)}
            className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-white rounded-xl text-xs font-semibold flex items-center gap-1.5 transition border border-slate-700"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-400" />
            {t('admin.downloadCsv')}
          </button>

          <button
            type="button"
            onClick={() => handleDownloadPdf(reportLang)}
            className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-semibold flex items-center gap-1.5 transition shadow-lg shadow-emerald-950"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{t('admin.downloadPdf')}</span>
          </button>
        </div>
      </div>

      {/* 2. Summary Metric Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <div className="bg-slate-900 border border-slate-800 p-4 rounded-2xl shadow-sm">
          <div className="text-xs text-slate-400 flex items-center gap-1.5">
            <Sun className="w-4 h-4 text-emerald-400" />
            {t('admin.cardTotalNet')}
          </div>
          <div className="text-2xl font-black text-emerald-400 mt-2">
            {totalNet.toFixed(1)} <span className="text-xs font-normal text-slate-400">{t('admin.hourUnit')}</span>
          </div>
        </div>

        <div className="bg-slate-900 border border-slate-800 p-4 rounded-2xl shadow-sm">
          <div className="text-xs text-slate-400 flex items-center gap-1.5">
            <Moon className="w-4 h-4 text-purple-400" />
            {t('admin.cardNight')}
          </div>
          <div className="text-2xl font-black text-purple-400 mt-2">
            {totalNight.toFixed(1)} <span className="text-xs font-normal text-slate-400">{t('admin.hourUnit')}</span>
          </div>
        </div>

        <div className="bg-slate-900 border border-slate-800 p-4 rounded-2xl shadow-sm">
          <div className="text-xs text-slate-400 flex items-center gap-1.5">
            <Clock className="w-4 h-4 text-amber-400" />
            {t('admin.cardSat')}
          </div>
          <div className="text-2xl font-black text-amber-400 mt-2">
            {totalSaturday.toFixed(1)} <span className="text-xs font-normal text-slate-400">{t('admin.hourUnit')}</span>
          </div>
        </div>

        <div className="bg-slate-900 border border-slate-800 p-4 rounded-2xl shadow-sm">
          <div className="text-xs text-slate-400 flex items-center gap-1.5">
            <PlusCircle className="w-4 h-4 text-rose-400" />
            {t('admin.cardOvertime')}
          </div>
          <div className="text-2xl font-black text-rose-400 mt-2">
            {totalOvertime.toFixed(1)} <span className="text-xs font-normal text-slate-400">{t('admin.hourUnit')}</span>
          </div>
          {totalOvertime > 0 && (
            <div className="flex items-center gap-2 mt-1 text-[10px] font-mono">
              <span className="text-amber-300">125%: {totalOvertime125.toFixed(1)}</span>
              <span className="text-slate-600">•</span>
              <span className="text-rose-300">150%: {totalOvertime150.toFixed(1)}</span>
            </div>
          )}
        </div>
      </div>

      {/* 2.1 Leave / Training Monthly Summary Strip */}
      {(() => {
        const vacRows = hoursList.filter((h) => h.entryType === 'vacation');
        const sickRows = hoursList.filter((h) => h.entryType === 'sick');
        const trainRows = hoursList.filter((h) => h.entryType === 'training');

        const sumHrs = (arr: any[]) => arr.reduce((a, r) => a + (r.netHours || 0), 0).toFixed(1);
        return (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div
              className={`px-4 py-3 rounded-2xl flex items-center justify-between border ${
                vacRows.length > 0
                  ? 'bg-sky-950/25 border-sky-500/35'
                  : 'bg-slate-900/70 border-slate-800'
              }`}
            >
              <span
                className={`text-xs font-bold flex items-center gap-1.5 ${
                  vacRows.length > 0 ? 'text-sky-300' : 'text-slate-400'
                }`}
              >
                <span>🌴</span>
                <span>{t('admin.leaveCardVacation')}</span>
              </span>
              <span
                className={`text-xs font-mono font-bold ${
                  vacRows.length > 0 ? 'text-white' : 'text-slate-500'
                }`}
              >
                {vacRows.length} {t('admin.leaveDaysUnit')} • {sumHrs(vacRows)} {t('admin.hourUnit')}
              </span>
            </div>
            <div
              className={`px-4 py-3 rounded-2xl flex items-center justify-between border ${
                sickRows.length > 0
                  ? 'bg-rose-950/25 border-rose-500/35'
                  : 'bg-slate-900/70 border-slate-800'
              }`}
            >
              <span
                className={`text-xs font-bold flex items-center gap-1.5 ${
                  sickRows.length > 0 ? 'text-rose-300' : 'text-slate-400'
                }`}
              >
                <span>🏥</span>
                <span>{t('admin.leaveCardSick')}</span>
              </span>
              <span
                className={`text-xs font-mono font-bold ${
                  sickRows.length > 0 ? 'text-white' : 'text-slate-500'
                }`}
              >
                {sickRows.length} {t('admin.leaveDaysUnit')} • {sumHrs(sickRows)} {t('admin.hourUnit')}
              </span>
            </div>
            <div
              className={`px-4 py-3 rounded-2xl flex items-center justify-between border ${
                trainRows.length > 0
                  ? 'bg-indigo-950/25 border-indigo-500/35'
                  : 'bg-slate-900/70 border-slate-800'
              }`}
            >
              <span
                className={`text-xs font-bold flex items-center gap-1.5 ${
                  trainRows.length > 0 ? 'text-indigo-300' : 'text-slate-400'
                }`}
              >
                <span>🎓</span>
                <span>{t('admin.leaveCardTraining')}</span>
              </span>
              <span
                className={`text-xs font-mono font-bold ${
                  trainRows.length > 0 ? 'text-white' : 'text-slate-500'
                }`}
              >
                {trainRows.length} {t('admin.leaveDaysUnit')} • {sumHrs(trainRows)} {t('admin.hourUnit')}
              </span>
            </div>
          </div>
        );
      })()}

      {/* Global Employees Monthly Norm Progress */}
      {globalSummaries.length > 0 && (
        <div className="bg-slate-900 border border-indigo-500/30 rounded-2xl p-4 shadow-md space-y-3">
          <div className="flex items-center gap-2 text-indigo-300 font-bold text-xs uppercase tracking-wider">
            <CalendarCheck className="w-4 h-4 text-indigo-400 shrink-0" />
            <span>{t('admin.empGlobalWorker')}</span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {globalSummaries.map((gs: any) => {
              const isOver = gs.status === 'overworked';
              const isUnderAlert = gs.shouldAlert && gs.status === 'underworked';
              const barPct = Math.min(100, Math.max(0, gs.progressPercent || 0));
              return (
                <div
                  key={gs.empId}
                  className={`p-3.5 rounded-xl border space-y-2 ${
                    isOver
                      ? 'bg-rose-950/25 border-rose-500/40'
                      : isUnderAlert
                      ? 'bg-amber-950/25 border-amber-500/40'
                      : 'bg-slate-950/60 border-slate-800'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-white text-xs truncate">{gs.name}</span>
                    <span className="text-xs font-mono font-bold text-indigo-300 shrink-0">
                      {t('admin.globalWorkedOf', {
                        worked: gs.workedHours,
                        target: gs.contractMonthlyHours,
                      })}
                    </span>
                  </div>
                  <div className="w-full h-2 bg-slate-800 rounded-full overflow-hidden">
                    <div
                      className={`h-full transition-all rounded-full ${
                        isOver
                          ? 'bg-rose-500'
                          : isUnderAlert
                          ? 'bg-amber-500'
                          : 'bg-emerald-500'
                      }`}
                      style={{ width: `${barPct}%` }}
                    />
                  </div>
                  {gs.shouldAlert && (
                    <div className="flex items-start gap-1.5 text-[11px] leading-snug pt-0.5">
                      <AlertTriangle
                        className={`w-3.5 h-3.5 shrink-0 mt-0.5 ${
                          isOver ? 'text-rose-400' : 'text-amber-400'
                        }`}
                      />
                      <span className={isOver ? 'text-rose-200' : 'text-amber-200'}>
                        {isOver
                          ? t('admin.globalAlertOverworkedDesc', {
                              hours: gs.overtimeMonthlyHours,
                              worked: gs.workedHours,
                              target: gs.contractMonthlyHours,
                            })
                          : t('admin.globalAlertUnderworkedDesc', {
                              hours: gs.remainingHours,
                              worked: gs.workedHours,
                              target: gs.contractMonthlyHours,
                              days: gs.remainingWorkingDays,
                            })}
                      </span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 3. Detailed Hours Table */}
      {isLoading ? (
        <div className="flex justify-center p-12">
          <Loader2 className="w-6 h-6 animate-spin text-emerald-400" />
        </div>
      ) : (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden shadow-xl">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-800 bg-slate-950/50 text-xs font-semibold text-slate-400 uppercase tracking-wider">
                  <th className="p-3.5">{t('admin.thDate')}</th>
                  <th className="p-3.5">{t('admin.thDay')}</th>
                  <th className="p-3.5">{t('admin.thEmployee')}</th>
                  <th className="p-3.5">{t('admin.thIn')}</th>
                  <th className="p-3.5">{t('admin.thOut')}</th>
                  <th className="p-3.5">{t('admin.thGross')}</th>
                  <th className="p-3.5">{t('admin.thLunch')}</th>
                  <th className="p-3.5">{t('admin.thNet')}</th>
                  <th className="p-3.5">{t('admin.thNight')}</th>
                  <th className="p-3.5">{t('admin.thSat')}</th>
                  <th className="p-3.5">{t('admin.thOvertime')}</th>
                  <th className="p-3.5">{t('admin.thNotes')}</th>
                  <th className="p-3.5 text-center">{t('admin.thActions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {hoursList.length === 0 ? (
                  <tr>
                    <td colSpan={13} className="p-8 text-center text-slate-500">
                      {t('admin.noShiftsPeriod')}
                    </td>
                  </tr>
                ) : (
                  hoursList.map((row, idx) => {
                    const isLeave = isLeaveEntryType(row.entryType);
                    const rowBorderClass =
                      row.entryType === 'vacation'
                        ? 'bg-sky-950/20 hover:bg-sky-900/25 transition border-l-2 border-l-sky-500'
                        : row.entryType === 'sick'
                          ? 'bg-rose-950/20 hover:bg-rose-900/25 transition border-l-2 border-l-rose-500'
                          : row.entryType === 'training'
                            ? 'bg-indigo-950/20 hover:bg-indigo-900/25 transition border-l-2 border-l-indigo-500'
                            : row.isCallout
                              ? 'bg-amber-950/20 hover:bg-amber-900/25 transition border-l-2 border-l-amber-500'
                              : 'hover:bg-slate-800/40 transition';

                    return (
                    <tr
                      key={`${row.empId}_${row.date}_${row.entryType || 'shift'}_${row.leaveId || row.sessionIndex || idx}`}
                      className={rowBorderClass}
                    >
                      <td className="p-3.5 font-mono text-xs text-slate-300 whitespace-nowrap">
                        <span>{formatIsoToDisplayDate(row.date)}</span>
                        {row.isManual && !isLeave && (
                          <span
                            className="text-amber-400 font-bold ml-1.5 text-sm cursor-help select-none"
                            title={t('admin.manualShiftTooltip')}
                          >
                            *
                          </span>
                        )}
                        {row.isPlannedFuture && (
                          <span className="ml-1.5 px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 text-[10px] font-sans font-semibold">
                            📅 {t('worker.plannedBadge')}
                          </span>
                        )}
                      </td>
                      <td className="p-3.5 whitespace-nowrap">
                        <span className="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                          {getDayOfWeek(row.date, i18n.language) || row.dayOfWeek}
                        </span>
                      </td>
                      <td className="p-3.5 font-semibold text-white">
                        {row.name}
                        <span className="block text-[11px] font-mono text-slate-400">{row.empId}</span>
                      </td>
                      <td className="p-3.5 text-xs text-slate-300">
                        {isLeave ? (
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-bold border whitespace-nowrap ${
                              row.entryType === 'vacation'
                                ? 'bg-sky-500/15 text-sky-300 border-sky-500/35'
                                : row.entryType === 'sick'
                                  ? 'bg-rose-500/15 text-rose-300 border-rose-500/35'
                                  : 'bg-indigo-500/15 text-indigo-300 border-indigo-500/35'
                            }`}
                          >
                            <span>
                              {row.entryType === 'vacation' ? '🌴' : row.entryType === 'sick' ? '🏥' : '🎓'}
                            </span>
                            <span>
                              {row.entryType === 'vacation'
                                ? t('admin.shiftVacation')
                                : row.entryType === 'sick'
                                  ? t('admin.shiftSick')
                                  : t('admin.shiftTraining')}
                            </span>
                          </span>
                        ) : (
                          <>
                            <span className="font-mono font-semibold">{row.firstIn}</span>
                            {row.isCallout && (
                              <span className="inline-flex items-center gap-1 mt-1 px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-[10px] text-amber-300 font-bold whitespace-nowrap">
                                ⚡{' '}
                                {i18n.language?.startsWith('he')
                                  ? `קריאה חוזרת #${row.sessionIndex || 2}`
                                  : i18n.language?.startsWith('en')
                                  ? `Call-out #${row.sessionIndex || 2}`
                                  : `Вызов #${row.sessionIndex || 2}`}
                              </span>
                            )}
                          </>
                        )}
                      </td>
                      <td className="p-3.5 text-xs text-slate-300">{row.lastOut}</td>
                      <td className="p-3.5 text-xs text-slate-400">{row.grossHours?.toFixed(2)}</td>
                      <td className="p-3.5 text-xs text-slate-500">
                        {row.lunchDeducted ? `-${row.lunchDeducted}${t('admin.hourUnit')}` : '0'}
                      </td>
                      <td className="p-3.5 font-bold text-emerald-400">
                        {row.netHours?.toFixed(2)} {t('admin.hourUnit')}
                      </td>
                      <td className="p-3.5 text-xs text-purple-400">
                        {row.nightHours > 0 ? `${row.nightHours.toFixed(2)} ${t('admin.hourUnit')}` : '—'}
                      </td>
                      <td className="p-3.5 text-xs text-amber-400">
                        {row.saturdayHours > 0 ? `${row.saturdayHours.toFixed(2)} ${t('admin.hourUnit')}` : '—'}
                      </td>
                      <td className="p-3.5 text-xs text-rose-400 whitespace-nowrap">
                        {row.overtimeHours > 0 ? (
                          <div>
                            <span className="font-semibold">
                              {row.overtimeHours.toFixed(2)} {t('admin.hourUnit')}
                            </span>
                            <span className="block text-[10px] font-mono text-slate-400 mt-0.5">
                              125%: {(row.overtime125Hours ?? Math.min(2, row.overtimeHours)).toFixed(1)} | 150%: {(row.overtime150Hours ?? Math.max(0, row.overtimeHours - 2)).toFixed(1)}
                            </span>
                          </div>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td
                        className="p-3.5 text-xs text-slate-400 max-w-xs truncate"
                        title={localizeSystemNote(row.notes || '', i18n.language)}
                      >
                        {row.notes ? (
                          isSystemGpsNote(row.notes) ? (
                            <span className="inline-flex items-center gap-1 text-amber-300 font-semibold bg-amber-500/10 border border-amber-500/25 px-2 py-0.5 rounded text-[11px]">
                              📍 {localizeSystemNote(row.notes, i18n.language)}
                            </span>
                          ) : (
                            localizeSystemNote(row.notes, i18n.language)
                          )
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="p-3.5 text-center whitespace-nowrap">
                        <div className="flex items-center justify-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              if (isLeave && row.leaveId) {
                                const rawParts = String(row.notes || '').split(' • ');
                                const customOnly = rawParts.slice(1).join(' • ');
                                setEditingLeave({
                                  id: row.leaveId,
                                  empId: row.empId,
                                  date: row.date,
                                  entryType: row.entryType,
                                  hours: row.netHours ?? 8.4,
                                  note: customOnly,
                                });
                                setIsLeaveModalOpen(true);
                                return;
                              }
                              setEditingShift(row);
                              setManualEmpId(row.empId);
                              setManualShiftDate(row.date);
                              const [startH = '08', startM = '00'] = (row.firstIn && row.firstIn !== '—' ? row.firstIn : '08:00').split(':');
                              const [endH = '17', endM = '00'] = (row.lastOut && row.lastOut !== '—' ? row.lastOut : '17:00').split(':');
                              setManualStartTime(`${startH.padStart(2, '0')}:${startM.padStart(2, '0')}`);
                              setManualEndTime(`${endH.padStart(2, '0')}:${endM.padStart(2, '0')}`);
                              setManualNotes(localizeSystemNote(row.notes || '', i18n.language));
                              const isNight =
                                row.firstIn &&
                                row.lastOut &&
                                row.firstIn !== '—' &&
                                row.lastOut !== '—' &&
                                row.lastOut < row.firstIn;
                              setIsNextDay(Boolean(isNight));
                              setIsManualOpen(true);
                            }}
                            title={t('admin.editShift')}
                            className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white transition"
                          >
                            <Edit2 className="w-3.5 h-3.5 text-emerald-400" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteConfirmShift(row)}
                            title={t('admin.deleteShift')}
                            className="p-1.5 rounded-lg bg-slate-800 hover:bg-rose-950/60 text-slate-400 hover:text-rose-400 transition"
                          >
                            <Trash2 className="w-3.5 h-3.5 text-rose-400" />
                          </button>
                        </div>
                      </td>
                    </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Modal: Quick Clock */}
      <Modal isOpen={isQuickOpen} onClose={() => setIsQuickOpen(false)} title={t('admin.quickModalTitle')}>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            quickMutation.mutate(quickForm);
          }}
          className="space-y-4"
        >
          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1">{t('admin.employee')}</label>
            <select
              required
              value={quickForm.empId}
              onChange={(e) => setQuickForm({ ...quickForm, empId: e.target.value })}
              className="w-full px-3.5 py-2 bg-slate-950 border border-slate-700 rounded-xl text-white text-sm"
            >
              {employees.map((emp) => (
                <option key={emp.empId} value={emp.empId}>
                  {emp.name} ({emp.empId})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1">{t('admin.action')}</label>
            <select
              value={quickForm.action}
              onChange={(e) => setQuickForm({ ...quickForm, action: e.target.value })}
              className="w-full px-3.5 py-2 bg-slate-950 border border-slate-700 rounded-xl text-white text-sm"
            >
              <option value="CLOCK_IN">{t('admin.quickClockInDesc')}</option>
              <option value="CLOCK_OUT">{t('admin.quickClockOutDesc')}</option>
            </select>
          </div>

          <div className="flex justify-end gap-3 pt-3">
            <button
              type="button"
              onClick={() => setIsQuickOpen(false)}
              className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl text-sm"
            >
              {t('admin.cancel')}
            </button>
            <button
              type="submit"
              disabled={quickMutation.isPending}
              className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-sm font-semibold flex items-center gap-2"
            >
              {quickMutation.isPending && <Loader2 className="w-4 h-4 animate-spin" />}
              {t('admin.quickSubmit')}
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal: Manual Shift Entry with 24-hour TimePicker */}
      <Modal
        isOpen={isManualOpen}
        onClose={() => {
          setIsManualOpen(false);
          setEditingShift(null);
        }}
        title={editingShift ? t('admin.editManualShift') : t('admin.manualShiftTitle')}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const willBeNextDay = isNextDay || manualEndTime < manualStartTime;
            const outDate = willBeNextDay ? addDays(manualShiftDate, 1) : manualShiftDate;
            const payload = {
              empId: manualEmpId,
              clockIn: `${manualShiftDate}T${manualStartTime}:00`,
              clockOut: `${outDate}T${manualEndTime}:00`,
              notes: manualNotes,
              logIds: editingShift?.logIds,
            };
            if (editingShift) {
              editMutation.mutate(payload);
            } else {
              manualMutation.mutate(payload);
            }
          }}
          className="space-y-4"
        >
          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1">
              {t('admin.employee')}
            </label>
            <select
              required
              disabled={Boolean(editingShift)}
              value={manualEmpId}
              onChange={(e) => setManualEmpId(e.target.value)}
              className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-white text-sm focus:outline-none focus:ring-1 focus:ring-emerald-500 disabled:opacity-60 disabled:cursor-not-allowed"
            >
              {employees.map((emp) => (
                <option key={emp.empId} value={emp.empId}>
                  {emp.name} ({emp.empId})
                </option>
              ))}
            </select>
          </div>

          <div>
            <DatePicker
              label={t('admin.shiftDate')}
              required
              value={manualShiftDate}
              onChange={setManualShiftDate}
              className="w-full"
            />
          </div>

          {/* Quick Shift Presets Bar */}
          <div>
            <label className="block text-xs font-semibold text-slate-400 mb-1.5">
              {t('admin.quickShiftPresets')}
            </label>
            <div dir="ltr" className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setManualStartTime('08:00');
                  setManualEndTime('17:00');
                  setIsNextDay(false);
                }}
                className={`py-1.5 px-2 rounded-xl text-xs font-semibold border transition text-center ${
                  manualStartTime === '08:00' && manualEndTime === '17:00' && !isNextDay
                    ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40 shadow-sm'
                    : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white hover:border-slate-700'
                }`}
              >
                ☀️ 08:00 — 17:00
              </button>
              <button
                type="button"
                onClick={() => {
                  setManualStartTime('07:00');
                  setManualEndTime('16:00');
                  setIsNextDay(false);
                }}
                className={`py-1.5 px-2 rounded-xl text-xs font-semibold border transition text-center ${
                  manualStartTime === '07:00' && manualEndTime === '16:00' && !isNextDay
                    ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40 shadow-sm'
                    : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white hover:border-slate-700'
                }`}
              >
                🌅 07:00 — 16:00
              </button>
              <button
                type="button"
                onClick={() => {
                  setManualStartTime('15:00');
                  setManualEndTime('23:00');
                  setIsNextDay(false);
                }}
                className={`py-1.5 px-2 rounded-xl text-xs font-semibold border transition text-center ${
                  manualStartTime === '15:00' && manualEndTime === '23:00' && !isNextDay
                    ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40 shadow-sm'
                    : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white hover:border-slate-700'
                }`}
              >
                🌆 15:00 — 23:00
              </button>
              <button
                type="button"
                onClick={() => {
                  setManualStartTime('22:00');
                  setManualEndTime('06:00');
                  setIsNextDay(true);
                }}
                className={`py-1.5 px-2 rounded-xl text-xs font-semibold border transition text-center ${
                  manualStartTime === '22:00' && manualEndTime === '06:00' && isNextDay
                    ? 'bg-purple-500/20 text-purple-300 border-purple-500/40 shadow-sm'
                    : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white hover:border-slate-700'
                }`}
              >
                🌙 22:00 — 06:00
              </button>
            </div>
          </div>

          {/* Time pickers: 24h Hour and Minute Selectors */}
          <div className="grid grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1">
                {t('admin.clockInTime')}
              </label>
              <div
                dir="ltr"
                className="flex items-center gap-1 bg-slate-950 border border-slate-700 rounded-xl px-2 py-1.5 focus-within:ring-1 focus-within:ring-emerald-500"
              >
                <select
                  value={manualStartTime.split(':')[0] || '08'}
                  onChange={(e) => {
                    const m = manualStartTime.split(':')[1] || '00';
                    setManualStartTime(`${e.target.value}:${m}`);
                  }}
                  className="bg-transparent text-white text-xs font-mono font-bold px-1 py-1 focus:outline-none cursor-pointer flex-1 text-center"
                >
                  {HOUR_OPTIONS.map((val) => (
                    <option key={val} value={val} className="bg-slate-900 text-white font-mono">
                      {val}
                    </option>
                  ))}
                </select>
                <span className="text-slate-500 font-bold select-none">:</span>
                <select
                  value={manualStartTime.split(':')[1] || '00'}
                  onChange={(e) => {
                    const h = manualStartTime.split(':')[0] || '08';
                    setManualStartTime(`${h}:${e.target.value}`);
                  }}
                  className="bg-transparent text-white text-xs font-mono font-bold px-1 py-1 focus:outline-none cursor-pointer flex-1 text-center"
                >
                  {MINUTE_OPTIONS.map((m) => (
                    <option key={m} value={m} className="bg-slate-900 text-white font-mono">
                      {m}
                    </option>
                  ))}
                </select>
              </div>
              {/* Quick minute snap buttons */}
              <div dir="ltr" className="flex items-center justify-center gap-1 mt-1.5">
                {['00', '15', '30', '45'].map((quickM) => (
                  <button
                    key={quickM}
                    type="button"
                    onClick={() => {
                      const h = manualStartTime.split(':')[0] || '08';
                      setManualStartTime(`${h}:${quickM}`);
                    }}
                    className={`px-1.5 py-0.5 rounded text-[10px] font-mono transition ${
                      (manualStartTime.split(':')[1] || '00') === quickM
                        ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 font-bold'
                        : 'bg-slate-900 text-slate-400 hover:text-white border border-slate-800'
                    }`}
                  >
                    :{quickM}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1">
                {t('admin.clockOutTime')}
              </label>
              <div
                dir="ltr"
                className="flex items-center gap-1 bg-slate-950 border border-slate-700 rounded-xl px-2 py-1.5 focus-within:ring-1 focus-within:ring-emerald-500"
              >
                <select
                  value={manualEndTime.split(':')[0] || '17'}
                  onChange={(e) => {
                    const m = manualEndTime.split(':')[1] || '00';
                    const newH = e.target.value;
                    setManualEndTime(`${newH}:${m}`);
                    if (parseInt(newH, 10) < parseInt(manualStartTime.split(':')[0] || '08', 10)) {
                      setIsNextDay(true);
                    }
                  }}
                  className="bg-transparent text-white text-xs font-mono font-bold px-1 py-1 focus:outline-none cursor-pointer flex-1 text-center"
                >
                  {HOUR_OPTIONS.map((val) => (
                    <option key={val} value={val} className="bg-slate-900 text-white font-mono">
                      {val}
                    </option>
                  ))}
                </select>
                <span className="text-slate-500 font-bold select-none">:</span>
                <select
                  value={manualEndTime.split(':')[1] || '00'}
                  onChange={(e) => {
                    const h = manualEndTime.split(':')[0] || '17';
                    setManualEndTime(`${h}:${e.target.value}`);
                  }}
                  className="bg-transparent text-white text-xs font-mono font-bold px-1 py-1 focus:outline-none cursor-pointer flex-1 text-center"
                >
                  {MINUTE_OPTIONS.map((m) => (
                    <option key={m} value={m} className="bg-slate-900 text-white font-mono">
                      {m}
                    </option>
                  ))}
                </select>
              </div>
              {/* Quick minute snap buttons */}
              <div dir="ltr" className="flex items-center justify-center gap-1 mt-1.5">
                {['00', '15', '30', '45'].map((quickM) => (
                  <button
                    key={quickM}
                    type="button"
                    onClick={() => {
                      const h = manualEndTime.split(':')[0] || '17';
                      setManualEndTime(`${h}:${quickM}`);
                    }}
                    className={`px-1.5 py-0.5 rounded text-[10px] font-mono transition ${
                      (manualEndTime.split(':')[1] || '00') === quickM
                        ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 font-bold'
                        : 'bg-slate-900 text-slate-400 hover:text-white border border-slate-800'
                    }`}
                  >
                    :{quickM}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="pt-1">
            <label className="flex items-center gap-2 cursor-pointer text-xs text-slate-400 hover:text-slate-200">
              <input
                type="checkbox"
                checked={isNextDay || manualEndTime < manualStartTime}
                onChange={(e) => setIsNextDay(e.target.checked)}
                className="rounded border-slate-700 bg-slate-950 text-emerald-500 focus:ring-emerald-500"
              />
              <span>{t('admin.nextDayNotice')}</span>
            </label>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1">
              {t('admin.thNotes')}
            </label>
            <input
              type="text"
              value={manualNotes}
              onChange={(e) => setManualNotes(e.target.value)}
              placeholder="Необязательно..."
              className="w-full px-3.5 py-2 bg-slate-950 border border-slate-700 rounded-xl text-white text-xs focus:outline-none focus:ring-1 focus:ring-emerald-500"
            />
          </div>

          <div className="flex items-center justify-between gap-3 pt-3 border-t border-slate-800">
            {editingShift ? (
              <button
                type="button"
                onClick={() => {
                  setIsManualOpen(false);
                  setDeleteConfirmShift(editingShift);
                }}
                className="px-3.5 py-2 bg-rose-950/40 border border-rose-800/60 hover:bg-rose-900/60 text-rose-300 rounded-xl text-xs font-bold flex items-center gap-1.5 transition"
              >
                <Trash2 className="w-3.5 h-3.5 text-rose-400" />
                <span>{t('admin.deleteShift')}</span>
              </button>
            ) : (
              <div />
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setIsManualOpen(false);
                  setEditingShift(null);
                }}
                className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl text-xs font-bold transition"
              >
                {t('admin.cancel')}
              </button>
              <button
                type="submit"
                disabled={manualMutation.isPending || editMutation.isPending}
                className="px-5 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold flex items-center gap-2 shadow-lg shadow-emerald-600/25 transition"
              >
                {(manualMutation.isPending || editMutation.isPending) && (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                )}
                <span>{editingShift ? t('admin.saveShiftChanges') : t('admin.saveShift')}</span>
              </button>
            </div>
          </div>
        </form>
      </Modal>

      {/* Modal: Delete Confirmation */}
      <Modal
        isOpen={Boolean(deleteConfirmShift)}
        onClose={() => setDeleteConfirmShift(null)}
        title={t('admin.deleteShift')}
      >
        <div className="space-y-4">
          <p className="text-sm text-slate-300">
            {t('admin.confirmDeleteShift')}
          </p>
          {deleteConfirmShift && (
            <div className="p-3 bg-slate-950 border border-slate-800 rounded-xl text-xs space-y-1">
              <div className="text-white font-semibold">
                {deleteConfirmShift.name} ({deleteConfirmShift.empId})
              </div>
              <div className="text-slate-400 font-mono">
                {isLeaveEntryType(deleteConfirmShift.entryType)
                  ? `${formatIsoToDisplayDate(deleteConfirmShift.date)}: ${localizeSystemNote(deleteConfirmShift.notes || '', i18n.language)} (${deleteConfirmShift.netHours} ${t('admin.hourUnit')})`
                  : `${formatIsoToDisplayDate(deleteConfirmShift.date)}: ${deleteConfirmShift.firstIn} — ${deleteConfirmShift.lastOut} (${deleteConfirmShift.netHours} ${t('admin.hourUnit')})`}
              </div>
            </div>
          )}
          <div className="flex justify-end gap-3 pt-2 border-t border-slate-800">
            <button
              type="button"
              onClick={() => setDeleteConfirmShift(null)}
              className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl text-sm"
            >
              {t('admin.cancel')}
            </button>
            <button
              type="button"
              disabled={deleteMutation.isPending}
              onClick={() => {
                if (deleteConfirmShift) {
                  deleteMutation.mutate({
                    logIds: deleteConfirmShift.logIds,
                    empId: deleteConfirmShift.empId,
                    date: deleteConfirmShift.date,
                    leaveId: deleteConfirmShift.leaveId,
                  });
                }
              }}
              className="px-4 py-2 bg-rose-600 hover:bg-rose-500 text-white rounded-xl text-sm font-semibold flex items-center gap-2"
            >
              {deleteMutation.isPending && <Loader2 className="w-4 h-4 animate-spin" />}
              {t('admin.deleteShift')}
            </button>
          </div>
        </div>
      </Modal>
      {/* Modal: Manual / Planned Leave, Sick & Training Entry */}
      <LeaveEntryModal
        isOpen={isLeaveModalOpen}
        onClose={() => {
          setIsLeaveModalOpen(false);
          setEditingLeave(null);
        }}
        employees={employees}
        initialEmpId={selectedEmpId || undefined}
        initialStartDate={startDate}
        editingEntry={editingLeave}
      />
    </div>
  );
}
