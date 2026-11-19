import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Palmtree, Stethoscope, GraduationCap, Loader2, Users, Check, Clock, AlertCircle } from 'lucide-react';
import { LeaveType, getJerusalemParts } from '@timetracker/shared';
import { Modal } from './ui/Modal';
import { DatePicker } from './ui/DatePicker';
import { apiRequest } from '../lib/api';

export interface LeaveEmployeeOption {
  id: number;
  empId: string;
  name: string;
}

export interface EditingLeaveEntry {
  id: number;
  employeeId?: number;
  empId?: string;
  date: string;
  entryType: LeaveType;
  hours: number;
  note?: string | null;
}

interface LeaveEntryModalProps {
  isOpen: boolean;
  onClose: () => void;
  employees: LeaveEmployeeOption[];
  initialEmpId?: string;
  initialEmployeeId?: number;
  initialEntryType?: LeaveType;
  initialStartDate?: string;
  initialEndDate?: string;
  editingEntry?: EditingLeaveEntry | null;
  onSuccess?: () => void;
}

const HOUR_PRESETS = [0, 4.2, 8, 8.4, 8.6, 9];

export function LeaveEntryModal({
  isOpen,
  onClose,
  employees,
  initialEmpId,
  initialEmployeeId,
  initialEntryType = 'vacation',
  initialStartDate,
  initialEndDate,
  editingEntry,
  onSuccess,
}: LeaveEntryModalProps) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();

  const todayStr = getJerusalemParts(new Date()).dateStr;

  const [entryType, setEntryType] = useState<LeaveType>(initialEntryType);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [empSearch, setEmpSearch] = useState('');
  const [startDate, setStartDate] = useState(initialStartDate || todayStr);
  const [endDate, setEndDate] = useState(initialEndDate || initialStartDate || todayStr);
  const [hours, setHours] = useState<string>('8.4');
  const [note, setNote] = useState('');
  const [skipOffDays, setSkipOffDays] = useState(true);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setFormError(null);
    setEmpSearch('');

    if (editingEntry) {
      setEntryType(editingEntry.entryType);
      const matched =
        employees.find((e) => e.id === editingEntry.employeeId || e.empId === editingEntry.empId) ||
        employees[0];
      setSelectedIds(matched ? [matched.id] : []);
      setStartDate(editingEntry.date);
      setEndDate(editingEntry.date);
      setHours(String(editingEntry.hours ?? 8.4));
      setNote(editingEntry.note || '');
      setSkipOffDays(false);
    } else {
      setEntryType(initialEntryType);
      const preselect =
        employees.find(
          (e) =>
            (initialEmployeeId && e.id === initialEmployeeId) ||
            (initialEmpId && e.empId === initialEmpId)
        ) || employees[0];
      setSelectedIds(preselect ? [preselect.id] : []);
      const sDate = initialStartDate || todayStr;
      setStartDate(sDate);
      setEndDate(initialEndDate || sDate);
      setHours('8.4');
      setNote('');
      setSkipOffDays(true);
    }
  }, [isOpen, editingEntry, initialEmpId, initialEmployeeId, initialEntryType, initialStartDate, initialEndDate, employees, todayStr]);

  const mutation = useMutation({
    mutationFn: async () => {
      const parsedHours = parseFloat(hours);
      if (isNaN(parsedHours) || parsedHours < 0 || parsedHours > 24) {
        throw new Error('Укажите корректное количество часов (от 0 до 24)');
      }

      if (editingEntry) {
        return apiRequest(`/api/client/leave/${editingEntry.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            entryType,
            date: startDate,
            hours: parsedHours,
            note,
          }),
        });
      }

      if (selectedIds.length === 0) {
        throw new Error('Выберите хотя бы одного сотрудника');
      }

      if (endDate < startDate) {
        throw new Error('Дата окончания не может быть раньше даты начала');
      }

      return apiRequest('/api/client/leave', {
        method: 'POST',
        body: JSON.stringify({
          employeeIds: selectedIds,
          entryType,
          startDate,
          endDate,
          hours: parsedHours,
          note,
          skipOffDays,
        }),
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['client-schedule'] });
      queryClient.invalidateQueries({ queryKey: ['client-hours'] });
      queryClient.invalidateQueries({ queryKey: ['client-employees'] });
      queryClient.invalidateQueries({ queryKey: ['client-logs-recent'] });
      onSuccess?.();
      onClose();
    },
    onError: (err: any) => {
      setFormError(err?.message || 'Ошибка сохранения');
    },
  });

  const toggleEmployee = (id: number) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const filteredEmployees = empSearch.trim()
    ? employees.filter(
        (e) =>
          e.name.toLowerCase().includes(empSearch.trim().toLowerCase()) ||
          e.empId.toLowerCase().includes(empSearch.trim().toLowerCase())
      )
    : employees;

  const isMultiDay = !editingEntry && endDate > startDate;

  const typeOptions: Array<{
    id: LeaveType;
    label: string;
    emoji: string;
    icon: typeof Palmtree;
    activeClass: string;
  }> = [
    {
      id: 'vacation',
      label: t('admin.shiftVacation'),
      emoji: '🌴',
      icon: Palmtree,
      activeClass: 'bg-sky-500/20 text-sky-300 border-sky-500/60 ring-1 ring-sky-500/30',
    },
    {
      id: 'sick',
      label: t('admin.shiftSick'),
      emoji: '🏥',
      icon: Stethoscope,
      activeClass: 'bg-rose-500/20 text-rose-300 border-rose-500/60 ring-1 ring-rose-500/30',
    },
    {
      id: 'training',
      label: t('admin.shiftTraining'),
      emoji: '🎓',
      icon: GraduationCap,
      activeClass: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/60 ring-1 ring-indigo-500/30',
    },
  ];

  const isHe = i18n.language === 'he';

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={t('admin.planLeaveTitle')}
      maxWidth="max-w-xl"
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setFormError(null);
          mutation.mutate();
        }}
        className="space-y-4"
      >
        {formError && (
          <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 text-rose-400" />
            <span>{formError}</span>
          </div>
        )}

        {/* 1. Entry Type Picker */}
        <div>
          <label className="block text-xs font-semibold text-slate-300 mb-1.5">
            {t('admin.leaveTypeLabel')}
          </label>
          <div className="grid grid-cols-3 gap-2">
            {typeOptions.map((opt) => {
              const Icon = opt.icon;
              const active = entryType === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setEntryType(opt.id)}
                  className={`py-2.5 px-3 rounded-xl border text-xs font-bold flex flex-col items-center justify-center gap-1 transition cursor-pointer ${
                    active
                      ? opt.activeClass
                      : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-center gap-1.5">
                    <Icon className="w-4 h-4" />
                    <span>{opt.emoji}</span>
                  </div>
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* 2. Employee Selection */}
        <div>
          <div className="flex items-center justify-between mb-1.5">
            <label className="text-xs font-semibold text-slate-300 flex items-center gap-1.5">
              <Users className="w-3.5 h-3.5 text-emerald-400" />
              <span>{t('admin.leaveEmployeesLabel')}</span>
              {!editingEntry && (
                <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 font-mono text-[10px]">
                  {selectedIds.length} / {employees.length}
                </span>
              )}
            </label>
            {!editingEntry && employees.length > 1 && (
              <div className="flex items-center gap-2 text-[11px]">
                <button
                  type="button"
                  onClick={() => setSelectedIds(employees.map((e) => e.id))}
                  className="text-emerald-400 hover:text-emerald-300 font-semibold"
                >
                  {t('admin.leaveSelectAll')}
                </button>
                <span className="text-slate-600">•</span>
                <button
                  type="button"
                  onClick={() => setSelectedIds([])}
                  className="text-slate-400 hover:text-slate-200"
                >
                  {isHe ? 'נקה' : 'Очистить'}
                </button>
              </div>
            )}
          </div>

          {editingEntry ? (
            <div className="px-3.5 py-2.5 bg-slate-950 border border-slate-800 rounded-xl text-xs font-semibold text-white">
              {(() => {
                const emp = employees.find(
                  (e) => e.id === editingEntry.employeeId || e.empId === editingEntry.empId
                );
                return emp ? `${emp.name} (${emp.empId})` : editingEntry.empId;
              })()}
            </div>
          ) : (
            <div className="bg-slate-950 border border-slate-800 rounded-xl p-2 space-y-2">
              {employees.length > 6 && (
                <input
                  type="text"
                  value={empSearch}
                  onChange={(e) => setEmpSearch(e.target.value)}
                  placeholder={isHe ? 'חיפוש עובד...' : 'Поиск сотрудника...'}
                  className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-800 rounded-lg text-xs text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500"
                />
              )}
              <div className="max-h-36 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                {filteredEmployees.map((emp) => {
                  const checked = selectedIds.includes(emp.id);
                  return (
                    <button
                      key={emp.id}
                      type="button"
                      onClick={() => toggleEmployee(emp.id)}
                      className={`px-2.5 py-1.5 rounded-lg border text-left rtl:text-right text-xs flex items-center justify-between gap-2 transition ${
                        checked
                          ? 'bg-emerald-500/15 border-emerald-500/40 text-white font-semibold'
                          : 'bg-slate-900/60 border-slate-800/80 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      <span className="truncate">
                        {emp.name}{' '}
                        <span className="text-[10px] font-mono text-slate-500">({emp.empId})</span>
                      </span>
                      {checked && <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* 3. Dates (Single date when editing, Date Range when creating/planning) */}
        <div className={`grid gap-3 ${editingEntry ? 'grid-cols-1' : 'grid-cols-1 sm:grid-cols-2'}`}>
          <DatePicker
            label={editingEntry ? t('admin.shiftDate') : t('admin.dateFrom')}
            required
            value={startDate}
            onChange={(val) => {
              setStartDate(val);
              if (endDate < val) setEndDate(val);
            }}
            className="w-full"
          />
          {!editingEntry && (
            <DatePicker
              label={t('admin.dateTo')}
              required
              min={startDate}
              value={endDate}
              onChange={setEndDate}
              className="w-full"
            />
          )}
        </div>

        {/* Skip scheduled days off option for ranges */}
        {isMultiDay && (
          <label className="flex items-center gap-2 cursor-pointer text-xs text-slate-300 bg-slate-950/60 border border-slate-800 rounded-xl px-3 py-2">
            <input
              type="checkbox"
              checked={skipOffDays}
              onChange={(e) => setSkipOffDays(e.target.checked)}
              className="rounded border-slate-700 bg-slate-950 text-emerald-500 focus:ring-emerald-500"
            />
            <span>{t('admin.leaveSkipOffDays')}</span>
          </label>
        )}

        {/* 4. Paid / Credited Hours per Day */}
        <div>
          <label className="block text-xs font-semibold text-slate-300 mb-1.5 flex items-center gap-1.5">
            <Clock className="w-3.5 h-3.5 text-emerald-400" />
            <span>{t('admin.leaveHoursPerDay')}</span>
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="number"
              step="0.1"
              min="0"
              max="24"
              required
              value={hours}
              onChange={(e) => setHours(e.target.value)}
              dir="ltr"
              className="w-24 px-3 py-2 bg-slate-950 border border-slate-700 rounded-xl text-white font-mono text-sm font-bold focus:outline-none focus:border-emerald-500"
            />
            <div className="flex flex-wrap gap-1.5" dir="ltr">
              {HOUR_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setHours(String(preset))}
                  className={`px-2.5 py-1.5 rounded-lg text-[11px] font-mono font-semibold border transition ${
                    parseFloat(hours) === preset
                      ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50'
                      : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
                  }`}
                >
                  {preset}h
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* 5. Optional Note */}
        <div>
          <label className="block text-xs font-semibold text-slate-300 mb-1">
            {t('admin.leaveReasonLabel')}
          </label>
          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={t('admin.leaveReasonPlaceholder')}
            className="w-full px-3.5 py-2 bg-slate-950 border border-slate-700 rounded-xl text-white text-xs focus:outline-none focus:border-emerald-500"
          />
        </div>

        {/* Footer Buttons */}
        <div className="flex justify-end gap-2 pt-3 border-t border-slate-800">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl text-xs font-bold transition"
          >
            {t('admin.cancel')}
          </button>
          <button
            type="submit"
            disabled={mutation.isPending}
            className="px-5 py-2 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white rounded-xl text-xs font-bold flex items-center gap-2 shadow-lg shadow-emerald-600/25 transition"
          >
            {mutation.isPending && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            <span>{t('admin.leaveSaveBtn')}</span>
          </button>
        </div>
      </form>
    </Modal>
  );
}
