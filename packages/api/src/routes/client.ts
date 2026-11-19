import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { prisma } from '@timetracker/db';
import {
  calculateDailySessionsBreakdown,
  getJerusalemParts,
  WorkSession,
  ClientShiftsConfig,
  PayrollSystemId,
  PayrollCodesConfig,
  jerusalemDateTimeToDate,
  parseClientDateTime,
  addDays,
  formatIsoToDisplayDate,
  getDayOfWeek,
  evaluateGlobalMonthlyStatus,
  GlobalMonthlyEvaluation,
  normalizePositionsList,
  enumerateDateRange,
  isLeaveEntryType,
} from '@timetracker/shared';
import { authRequired, requireRole } from '../middleware/auth';
import { encryptField, decryptField } from '../utils/encryption';
import { generateCsvReport, ReportRow } from '../services/csvReportService';
import { generatePdfReport } from '../services/pdfReportService';
import { IsraeliInvoiceService } from '../services/israeliInvoiceService';
import {
  aggregateMonthlyPayroll,
  generatePayrollExportFile,
  DEFAULT_PAYROLL_CODES,
} from '../services/payrollIntegrationService';

export const clientRouter = Router();

// Require client or foreman role
clientRouter.use(authRequired, requireRole('client', 'foreman'));

/**
 * Helper to get active clientId from session
 */
function getTargetClientId(req: Request): string {
  return req.user?.clientId ?? req.user?.id ?? '';
}

async function ensurePositionInClientList(clientId: string, position?: string | null) {
  const cleanPos = position?.trim();
  if (!cleanPos || !clientId) return;
  try {
    const client = await prisma.client.findUnique({
      where: { id: clientId },
      select: { positions: true },
    });
    const currentList = normalizePositionsList(client?.positions);
    if (!currentList.includes(cleanPos)) {
      await prisma.client.update({
        where: { id: clientId },
        data: { positions: [...currentList, cleanPos] },
      });
    }
  } catch (err) {
    console.error('Error syncing custom position to client positions list:', err);
  }
}

/**
 * 1. Employees: List
 */
clientRouter.get('/employees', async (req: Request, res: Response) => {
  try {
    const clientId = getTargetClientId(req);
    const isForeman = req.user?.role === 'foreman';

    const whereClause: any = { clientId };
    if (isForeman) {
      whereClause.foremanId = req.user?.id;
    }

    const [employees, clientRecord] = await Promise.all([
      prisma.employee.findMany({
        where: whereClause,
        include: {
          foreman: { select: { id: true, name: true } },
          sites: { include: { site: true } },
          schedules: true,
          logs: {
            take: 10,
            orderBy: { dateTime: 'desc' },
          },
        },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.client.findUnique({
        where: { id: clientId },
        select: { positions: true },
      }),
    ]);

    // Compute current-month worked hours for Global Employees if any exist
    const hasGlobalEmployees = employees.some(
      (emp) => emp.isGlobal && (emp.contractMonthlyHours ?? 0) > 0
    );
    const workedHoursByEmpId = new Map<string, number>();
    const now = new Date();
    const currentMonthStr = getJerusalemParts(now).dateStr.slice(0, 7);

    if (hasGlobalEmployees) {
      try {
        const monthStart = jerusalemDateTimeToDate(`${currentMonthStr}-01`, '00:00');
        const { rows } = await computeClientReportRows(
          clientId,
          monthStart,
          now,
          isForeman ? req.user?.id : undefined,
          undefined,
          true
        );
        for (const r of rows) {
          if (r.date.startsWith(currentMonthStr)) {
            workedHoursByEmpId.set(
              r.empId,
              (workedHoursByEmpId.get(r.empId) ?? 0) + r.netHours
            );
          }
        }
      } catch (calcErr) {
        console.error('Error computing global employee monthly hours:', calcErr);
      }
    }

    const enriched = employees.map((emp) => {
      const lastLog = emp.logs[0];
      const isOnShift = lastLog ? lastLog.action === 'CLOCK_IN' || lastLog.action === 'AUTO_RESUME' : false;
      let activeClockInTime = lastLog?.dateTime ?? null;
      if (isOnShift) {
        for (const l of emp.logs) {
          if (l.action === 'CLOCK_IN') {
            activeClockInTime = l.dateTime;
          } else if (l.action === 'AUTO_RESUME' || l.action === 'AUTO_PAUSE') {
            continue;
          } else {
            break;
          }
        }
      }

      let globalMonthlyStatus: GlobalMonthlyEvaluation | null = null;
      if (emp.isGlobal && (emp.contractMonthlyHours ?? 0) > 0) {
        globalMonthlyStatus = evaluateGlobalMonthlyStatus({
          workedHours: workedHoursByEmpId.get(emp.empId) ?? 0,
          contractMonthlyHours: emp.contractMonthlyHours!,
          periodMonth: currentMonthStr,
          now,
          schedules: emp.schedules,
        });
      }

      return {
        ...emp,
        phone: decryptField(emp.phone),
        isOnShift,
        lastLogAction: lastLog?.action ?? null,
        lastLogTime: activeClockInTime,
        globalMonthlyStatus,
      };
    });

    res.json({
      success: true,
      employees: enriched,
      positions: normalizePositionsList(clientRecord?.positions),
    });
  } catch (err) {
    console.error('List employees error:', err);
    res.status(500).json({ error: 'Ошибка получения сотрудников' });
  }
});

const createEmployeeSchema = z.object({
  empId: z.string().min(2),
  name: z.string().min(2),
  phone: z.string().max(40).nullable().optional(),
  position: z.string().max(120).nullable().optional(),
  isMobile: z.boolean().default(false),
  strictGps: z.boolean().default(false),
  multiSiteTransit: z.boolean().default(false),
  autoCloseShift: z.boolean().default(false),
  isGlobal: z.boolean().default(false),
  contractMonthlyHours: z.preprocess(
    (v) => (v === '' || v === null || v === undefined ? null : Number(v)),
    z.number().min(0).max(744).nullable().optional()
  ),
  geofence: z.any().optional(),
  shifts: z.any().optional(),
  foremanId: z.string().optional().nullable(),
  siteIds: z.array(z.string()).optional(),
});

/**
 * 2. Employees: Create (client & foreman)
 */
clientRouter.post('/employees', requireRole('client', 'foreman'), async (req: Request, res: Response) => {
  try {
    const clientId = getTargetClientId(req);
    const data = createEmployeeSchema.parse(req.body);

    const existing = await prisma.employee.findUnique({
      where: { empId: data.empId },
    });
    if (existing) {
      res.status(400).json({ error: 'Сотрудник с таким ID уже существует' });
      return;
    }

    let finalGeofence = data.geofence || null;
    if (data.siteIds && data.siteIds.length > 0) {
      const isDefaultTelAviv = !finalGeofence || (
        Math.abs(Number(finalGeofence.lat) - 32.0853) < 0.001 &&
        Math.abs(Number(finalGeofence.lng) - 34.7818) < 0.001
      );
      if (isDefaultTelAviv) {
        const primarySite = await prisma.workSite.findFirst({
          where: { id: { in: data.siteIds }, clientId },
        });
        if (primarySite && primarySite.lat && primarySite.lng) {
          finalGeofence = {
            lat: primarySite.lat,
            lng: primarySite.lng,
            radius: primarySite.radius || 100,
            address: primarySite.address || primarySite.name,
          };
        }
      }
    }

    const cleanPosition = data.position?.trim() || null;

    const created = await prisma.employee.create({
      data: {
        clientId,
        empId: data.empId,
        encryptedIdentity: encryptField(data.empId),
        name: data.name,
        phone: encryptField(data.phone),
        position: cleanPosition,
        isMobile: data.isMobile,
        strictGps: data.strictGps,
        multiSiteTransit: data.isMobile ? false : data.multiSiteTransit,
        autoCloseShift: data.autoCloseShift,
        isGlobal: data.isGlobal,
        contractMonthlyHours: data.isGlobal ? (data.contractMonthlyHours ?? null) : null,
        geofence: finalGeofence,
        shifts: data.shifts || null,
        foremanId: data.foremanId || null,
        ...(data.siteIds && data.siteIds.length > 0
          ? {
              sites: {
                create: data.siteIds.map((siteId) => ({ siteId })),
              },
            }
          : {}),
      },
      include: {
        sites: { include: { site: true } },
        foreman: { select: { id: true, name: true } },
      },
    });

    if (cleanPosition) {
      await ensurePositionInClientList(clientId, cleanPosition);
    }

    res.json({
      success: true,
      employee: {
        ...created,
        phone: decryptField(created.phone),
      },
    });
  } catch (err) {
    if (err instanceof z.ZodError) {
      res.status(400).json({ error: 'Заполните обязательные поля корректно' });
      return;
    }
    console.error('Create employee error:', err);
    res.status(500).json({ error: 'Ошибка создания сотрудника' });
  }
});

/**
 * 3. Employees: Update (client & foreman)
 */
clientRouter.put('/employees/:empId', requireRole('client', 'foreman'), async (req: Request, res: Response) => {
  try {
    const clientId = getTargetClientId(req);
    const currentEmpId = req.params['empId'] as string;
    const {
      name,
      newEmpId,
      phone,
      position,
      isMobile,
      strictGps,
      multiSiteTransit,
      autoCloseShift,
      isGlobal,
      contractMonthlyHours,
      geofence,
      shifts,
      foremanId,
      siteIds,
    } = req.body;

    const employee = await prisma.employee.findFirst({
      where: { empId: currentEmpId, clientId },
    });
    if (!employee) {
      res.status(404).json({ error: 'Сотрудник не найден' });
      return;
    }

    let finalEmpId = employee.empId;
    if (newEmpId && newEmpId !== currentEmpId) {
      const existing = await prisma.employee.findUnique({ where: { empId: newEmpId } });
      if (existing) {
        res.status(400).json({ error: 'Сотрудник с таким ID ссылки уже существует' });
        return;
      }
      finalEmpId = newEmpId;
    }

    let finalGeofence = geofence;
    if (siteIds !== undefined && Array.isArray(siteIds) && siteIds.length > 0 && finalGeofence) {
      const isDefaultTelAviv =
        Math.abs(Number(finalGeofence.lat) - 32.0853) < 0.001 &&
        Math.abs(Number(finalGeofence.lng) - 34.7818) < 0.001;
      if (isDefaultTelAviv) {
        const primarySite = await prisma.workSite.findFirst({
          where: { id: { in: siteIds }, clientId },
        });
        if (primarySite && primarySite.lat && primarySite.lng) {
          finalGeofence = {
            lat: primarySite.lat,
            lng: primarySite.lng,
            radius: primarySite.radius || 100,
            address: primarySite.address || primarySite.name,
          };
        }
      }
    }

    if (siteIds !== undefined && Array.isArray(siteIds)) {
      await prisma.employeeSite.deleteMany({ where: { employeeId: employee.id } });
      if (siteIds.length > 0) {
        await prisma.employeeSite.createMany({
          data: siteIds.map((sId: string) => ({
            employeeId: employee.id,
            siteId: sId,
          })),
        });
      }
    }

    const parsedContractHours =
      contractMonthlyHours === '' || contractMonthlyHours === null || contractMonthlyHours === undefined
        ? null
        : Number(contractMonthlyHours);

    const cleanPosition =
      position !== undefined ? (typeof position === 'string' ? position.trim() || null : null) : undefined;

    const updated = await prisma.employee.update({
      where: { id: employee.id },
      data: {
        empId: finalEmpId,
        encryptedIdentity: encryptField(finalEmpId),
        ...(name ? { name } : {}),
        ...(phone !== undefined ? { phone: encryptField(phone) } : {}),
        ...(cleanPosition !== undefined ? { position: cleanPosition } : {}),
        ...(isMobile !== undefined ? { isMobile } : {}),
        ...(strictGps !== undefined ? { strictGps } : {}),
        ...(multiSiteTransit !== undefined
          ? { multiSiteTransit: isMobile ? false : Boolean(multiSiteTransit) }
          : {}),
        ...(autoCloseShift !== undefined ? { autoCloseShift } : {}),
        ...(isGlobal !== undefined ? { isGlobal: Boolean(isGlobal) } : {}),
        ...(contractMonthlyHours !== undefined
          ? {
              contractMonthlyHours:
                (isGlobal !== undefined ? Boolean(isGlobal) : employee.isGlobal) &&
                parsedContractHours !== null &&
                !isNaN(parsedContractHours)
                  ? parsedContractHours
                  : null,
            }
          : {}),
        ...(finalGeofence !== undefined ? { geofence: finalGeofence } : {}),
        ...(shifts !== undefined ? { shifts } : {}),
        ...(foremanId !== undefined ? { foremanId: foremanId || null } : {}),
      },
      include: {
        sites: { include: { site: true } },
        foreman: { select: { id: true, name: true } },
      },
    });

    if (cleanPosition) {
      await ensurePositionInClientList(clientId, cleanPosition);
    }

    res.json({
      success: true,
      employee: {
        ...updated,
        phone: decryptField(updated.phone),
      },
    });
  } catch (err) {
    console.error('Update employee error:', err);
    res.status(500).json({ error: 'Ошибка обновления сотрудника' });
  }
});

/**
 * 4. Employees: Delete (client only)
 */
clientRouter.delete('/employees/:empId', requireRole('client'), async (req: Request, res: Response) => {
  try {
    const clientId = getTargetClientId(req);
    const empId = req.params['empId'] as string;

    const employee = await prisma.employee.findFirst({
      where: { empId, clientId },
    });
    if (!employee) {
      res.status(404).json({ error: 'Сотрудник не найден' });
      return;
    }

    await prisma.employee.delete({ where: { id: employee.id } });
    res.json({ success: true });
  } catch (err) {
    console.error('Delete employee error:', err);
    res.status(500).json({ error: 'Ошибка удаления сотрудника' });
  }
});

/**
 * 5. Employees: Toggle mobile
 */
clientRouter.patch('/employees/:empId/mobile', async (req: Request, res: Response) => {
  try {
    const clientId = getTargetClientId(req);
    const empId = req.params['empId'] as string;

    const employee = await prisma.employee.findFirst({
      where: { empId, clientId },
    });
    if (!employee) {
      res.status(404).json({ error: 'Сотрудник не найден' });
      return;
    }

    const updated = await prisma.employee.update({
      where: { id: employee.id },
      data: { isMobile: !employee.isMobile },
    });

    res.json({ success: true, isMobile: updated.isMobile });
  } catch (err) {
    console.error('Patch employee mobile error:', err);
    res.status(500).json({ error: 'Ошибка изменения режима' });
  }
});

/**
 * 6. Employees: Force exit (closes open shift)
 */
clientRouter.post('/employees/:id/force-exit', async (req: Request, res: Response) => {
  try {
    const clientId = getTargetClientId(req);
    const id = parseInt(req.params['id'] as string, 10);

    const employee = await prisma.employee.findFirst({
      where: { id, clientId },
    });
    if (!employee) {
      res.status(404).json({ error: 'Сотрудник не найден' });
      return;
    }

    // Record CLOCK_OUT as manual force exit
    const log = await prisma.timeLog.create({
      data: {
        empId: employee.empId,
        employeeId: employee.id,
        clientId,
        action: 'CLOCK_OUT',
        isManual: true,
        dateTime: new Date(),
      },
    });

    res.json({ success: true, log });
  } catch (err) {
    console.error('Force exit error:', err);
    res.status(500).json({ error: 'Ошибка закрытия смены' });
  }
});

/**
 * 7. Foremen: CRUD (client only)
 */
clientRouter.get('/foremen', requireRole('client'), async (req: Request, res: Response) => {
  try {
    const clientId = getTargetClientId(req);
    const foremen = await prisma.foreman.findMany({
      where: { clientId },
      include: { _count: { select: { employees: true } } },
      orderBy: { createdAt: 'desc' },
    });
    res.json({ success: true, foremen });
  } catch (err) {
    console.error('List foremen error:', err);
    res.status(500).json({ error: 'Ошибка получения бригадиров' });
  }
});

clientRouter.post('/foremen', requireRole('client'), async (req: Request, res: Response) => {
  try {
    const clientId = getTargetClientId(req);
    const { username, password, name } = req.body;
    if (!username || !password || !name) {
      res.status(400).json({ error: 'Заполните имя, логин и пароль' });
      return;
    }

    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(password, salt);

    const foreman = await prisma.foreman.create({
      data: {
        clientId,
        username,
        passwordHash,
        name,
      },
    });

    res.json({ success: true, foreman });
  } catch (err) {
    console.error('Create foreman error:', err);
    res.status(500).json({ error: 'Ошибка создания бригадира' });
  }
});

clientRouter.post('/foremen/:id/toggle', requireRole('client'), async (req: Request, res: Response) => {
  try {
    const id = req.params['id'] as string;
    const f = await prisma.foreman.findUnique({ where: { id } });
    if (!f) {
      res.status(404).json({ error: 'Бригадир не найден' });
      return;
    }

    const updated = await prisma.foreman.update({
      where: { id },
      data: { isActive: !f.isActive },
    });

    res.json({ success: true, isActive: updated.isActive });
  } catch (err) {
    console.error('Toggle foreman error:', err);
    res.status(500).json({ error: 'Ошибка переключения статуса бригадира' });
  }
});

clientRouter.delete('/foremen/:id', requireRole('client'), async (req: Request, res: Response) => {
  try {
    const id = req.params['id'] as string;
    await prisma.foreman.delete({ where: { id } });
    res.json({ success: true });
  } catch (err) {
    console.error('Delete foreman error:', err);
    res.status(500).json({ error: 'Ошибка удаления бригадира' });
  }
});

/**
 * 8. Schedules: Get & Set (Weekly template + Specific date entries for vacation / sick / training / overrides)
 */
clientRouter.get('/schedule', async (req: Request, res: Response) => {
  try {
    const clientId = getTargetClientId(req);
    const isForeman = req.user?.role === 'foreman';
    const foremanFilter = isForeman ? { employee: { foremanId: req.user?.id } } : {};

    const todayStr = getJerusalemParts(new Date()).dateStr;
    const startDateParam = (req.query['startDate'] as string | undefined) || addDays(todayStr, -60);
    const endDateParam = (req.query['endDate'] as string | undefined) || addDays(todayStr, 365);

    const [schedules, dateEntries] = await Promise.all([
      prisma.schedule.findMany({
        where: { clientId, ...foremanFilter },
        include: { employee: { select: { id: true, empId: true, name: true } } },
      }),
      prisma.scheduleDateEntry.findMany({
        where: {
          clientId,
          ...foremanFilter,
          date: {
            gte: startDateParam,
            lte: endDateParam,
          },
        },
        include: { employee: { select: { id: true, empId: true, name: true } } },
        orderBy: [{ date: 'asc' }, { employeeId: 'asc' }],
      }),
    ]);

    res.json({ success: true, schedules, dateEntries });
  } catch (err) {
    console.error('Get schedule error:', err);
    res.status(500).json({ error: 'Ошибка получения расписания' });
  }
});

clientRouter.post('/schedule', async (req: Request, res: Response) => {
  try {
    const clientId = getTargetClientId(req);
    const isForeman = req.user?.role === 'foreman';
    const { items, dateOverrides, employeeId, dayOfWeek, shiftType } = req.body;

    // Verify access to referenced employees when acting as foreman or updating overrides
    const referencedEmpIds = new Set<number>();
    if (Array.isArray(items)) {
      for (const it of items) {
        if (typeof it?.employeeId === 'number') referencedEmpIds.add(it.employeeId);
      }
    }
    if (Array.isArray(dateOverrides)) {
      for (const ov of dateOverrides) {
        if (typeof ov?.employeeId === 'number') referencedEmpIds.add(ov.employeeId);
      }
    }
    if (typeof employeeId === 'number') referencedEmpIds.add(employeeId);

    const allowedEmpIds = new Set<number>();
    if (referencedEmpIds.size > 0) {
      const emps = await prisma.employee.findMany({
        where: {
          id: { in: Array.from(referencedEmpIds) },
          clientId,
          ...(isForeman ? { foremanId: req.user?.id } : {}),
        },
        select: { id: true },
      });
      for (const e of emps) allowedEmpIds.add(e.id);
    }

    let savedWeeklyCount = 0;
    if (Array.isArray(items) && items.length > 0) {
      const validItems = items.filter(
        (it) =>
          typeof it.employeeId === 'number' &&
          allowedEmpIds.has(it.employeeId) &&
          typeof it.dayOfWeek === 'number' &&
          typeof it.shiftType === 'string' &&
          !isLeaveEntryType(it.shiftType)
      );

      // Process in chunks of 100 inside Prisma transactions to avoid connection pool exhaustion on 400+ workers
      const CHUNK_SIZE = 100;
      for (let i = 0; i < validItems.length; i += CHUNK_SIZE) {
        const chunk = validItems.slice(i, i + CHUNK_SIZE);
        await prisma.$transaction(
          chunk.map((it) =>
            prisma.schedule.upsert({
              where: {
                employeeId_dayOfWeek: {
                  employeeId: it.employeeId,
                  dayOfWeek: it.dayOfWeek,
                },
              },
              update: { shiftType: it.shiftType },
              create: {
                clientId,
                employeeId: it.employeeId,
                dayOfWeek: it.dayOfWeek,
                shiftType: it.shiftType,
              },
            })
          )
        );
      }
      savedWeeklyCount = validItems.length;
    }

    let savedOverridesCount = 0;
    if (Array.isArray(dateOverrides) && dateOverrides.length > 0) {
      const validOverrides = dateOverrides.filter(
        (ov) =>
          typeof ov?.employeeId === 'number' &&
          allowedEmpIds.has(ov.employeeId) &&
          typeof ov?.date === 'string' &&
          /^\d{4}-\d{2}-\d{2}$/.test(ov.date)
      );

      const CHUNK_SIZE = 100;
      for (let i = 0; i < validOverrides.length; i += CHUNK_SIZE) {
        const chunk = validOverrides.slice(i, i + CHUNK_SIZE);
        await prisma.$transaction(
          chunk.map((ov) => {
            if (ov.remove) {
              return prisma.scheduleDateEntry.deleteMany({
                where: {
                  clientId,
                  employeeId: ov.employeeId,
                  date: ov.date,
                },
              });
            }
            const entryType = String(ov.entryType || 'off');
            const defaultHrs = isLeaveEntryType(entryType)
              ? typeof ov.hours === 'number' && ov.hours >= 0
                ? ov.hours
                : 8.4
              : 0;
            return prisma.scheduleDateEntry.upsert({
              where: {
                employeeId_date: {
                  employeeId: ov.employeeId,
                  date: ov.date,
                },
              },
              update: {
                entryType,
                hours: defaultHrs,
                ...(ov.note !== undefined ? { note: ov.note ? String(ov.note).trim() : null } : {}),
                isManual: true,
              },
              create: {
                clientId,
                employeeId: ov.employeeId,
                date: ov.date,
                entryType,
                hours: defaultHrs,
                note: ov.note ? String(ov.note).trim() : null,
                isManual: true,
              },
            });
          })
        );
      }
      savedOverridesCount = validOverrides.length;
    }

    if (Array.isArray(items) || Array.isArray(dateOverrides)) {
      res.json({ success: true, count: savedWeeklyCount, overridesCount: savedOverridesCount });
      return;
    }

    if (!allowedEmpIds.has(employeeId)) {
      res.status(404).json({ error: 'Сотрудник не найден' });
      return;
    }

    const schedule = await prisma.schedule.upsert({
      where: {
        employeeId_dayOfWeek: { employeeId, dayOfWeek },
      },
      update: { shiftType },
      create: { clientId, employeeId, dayOfWeek, shiftType },
    });

    res.json({ success: true, schedule });
  } catch (err) {
    console.error('Save schedule error:', err);
    res.status(500).json({ error: 'Ошибка сохранения расписания' });
  }
});

const leavePlanSchema = z.object({
  employeeIds: z.array(z.number().int().positive()).optional(),
  empId: z.string().optional(),
  entryType: z.enum(['vacation', 'sick', 'training']),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  hours: z.coerce.number().min(0).max(24).default(8.4),
  note: z.string().max(300).optional().nullable(),
  skipOffDays: z.boolean().default(true),
});

/**
 * 8.1 Planned & Manual Leave / Training Days (Отпуск, Больничный, Обучение)
 */
clientRouter.post('/leave', async (req: Request, res: Response) => {
  try {
    const clientId = getTargetClientId(req);
    const isForeman = req.user?.role === 'foreman';
    const data = leavePlanSchema.parse(req.body);

    const endDate = data.endDate || data.startDate;
    if (endDate < data.startDate) {
      res.status(400).json({ error: 'Дата окончания не может быть раньше даты начала' });
      return;
    }

    const dates = enumerateDateRange(data.startDate, endDate, 90);
    if (dates.length === 0) {
      res.status(400).json({ error: 'Некорректный диапазон дат (максимум 90 дней за раз)' });
      return;
    }

    const empWhere: any = {
      clientId,
      ...(isForeman ? { foremanId: req.user?.id } : {}),
    };

    if (data.employeeIds && data.employeeIds.length > 0) {
      empWhere.id = { in: data.employeeIds };
    } else if (data.empId) {
      empWhere.empId = data.empId;
    } else {
      res.status(400).json({ error: 'Не выбран ни один сотрудник' });
      return;
    }

    const employees = await prisma.employee.findMany({
      where: empWhere,
      include: { schedules: true },
    });

    if (employees.length === 0) {
      res.status(404).json({ error: 'Сотрудники не найдены' });
      return;
    }

    const cleanNote = data.note?.trim() || null;
    const ops: any[] = [];
    const createdDates: string[] = [];

    for (const emp of employees) {
      const schedByDow = new Map<number, string>();
      for (const s of emp.schedules) {
        schedByDow.set(s.dayOfWeek, s.shiftType);
      }

      for (const dStr of dates) {
        if (data.skipOffDays && dates.length > 1) {
          const [y, m, d] = dStr.split('-').map(Number);
          const dow = new Date(Date.UTC(y!, m! - 1, d!, 12, 0, 0)).getUTCDay();
          const schedShift = schedByDow.get(dow);
          const isDayOff = schedShift !== undefined ? schedShift === 'off' : dow === 5 || dow === 6;
          if (isDayOff) {
            continue;
          }
        }

        createdDates.push(dStr);
        ops.push(
          prisma.scheduleDateEntry.upsert({
            where: {
              employeeId_date: {
                employeeId: emp.id,
                date: dStr,
              },
            },
            update: {
              entryType: data.entryType,
              hours: data.hours,
              note: cleanNote,
              isManual: true,
            },
            create: {
              clientId,
              employeeId: emp.id,
              date: dStr,
              entryType: data.entryType,
              hours: data.hours,
              note: cleanNote,
              isManual: true,
            },
          })
        );
      }
    }

    if (ops.length === 0) {
      res.status(400).json({
        error:
          'В выбранном диапазоне нет рабочих дней по графику (попробуйте снять галочку «Пропускать выходные»)',
      });
      return;
    }

    const results = [];
    const CHUNK_SIZE = 100;
    for (let i = 0; i < ops.length; i += CHUNK_SIZE) {
      const chunkRes = await prisma.$transaction(ops.slice(i, i + CHUNK_SIZE));
      results.push(...chunkRes);
    }

    res.json({ success: true, count: results.length, entries: results });
  } catch (err) {
    if (err instanceof z.ZodError) {
      res.status(400).json({ error: 'Проверьте корректность данных (тип, даты, часы)' });
      return;
    }
    console.error('Create leave error:', err);
    res.status(500).json({ error: 'Ошибка сохранения отпуска / больничного / обучения' });
  }
});

clientRouter.put('/leave/:id', async (req: Request, res: Response) => {
  try {
    const clientId = getTargetClientId(req);
    const isForeman = req.user?.role === 'foreman';
    const id = parseInt(req.params['id'] as string, 10);
    if (isNaN(id)) {
      res.status(400).json({ error: 'Некорректный ID записи' });
      return;
    }

    const existing = await prisma.scheduleDateEntry.findFirst({
      where: {
        id,
        clientId,
        ...(isForeman ? { employee: { foremanId: req.user?.id } } : {}),
      },
    });
    if (!existing) {
      res.status(404).json({ error: 'Запись не найдена' });
      return;
    }

    const updateSchema = z.object({
      entryType: z.enum(['vacation', 'sick', 'training']).optional(),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      hours: z.coerce.number().min(0).max(24).optional(),
      note: z.string().max(300).optional().nullable(),
    });
    const parsed = updateSchema.parse(req.body);

    const updated = await prisma.scheduleDateEntry.update({
      where: { id },
      data: {
        ...(parsed.entryType !== undefined ? { entryType: parsed.entryType } : {}),
        ...(parsed.date !== undefined ? { date: parsed.date } : {}),
        ...(parsed.hours !== undefined ? { hours: parsed.hours } : {}),
        ...(parsed.note !== undefined ? { note: parsed.note?.trim() || null } : {}),
        isManual: true,
      },
    });

    res.json({ success: true, entry: updated });
  } catch (err) {
    if (err instanceof z.ZodError) {
      res.status(400).json({ error: 'Неверные данные для обновления' });
      return;
    }
    console.error('Update leave error:', err);
    res.status(500).json({ error: 'Ошибка обновления записи' });
  }
});

clientRouter.delete('/leave/:id', async (req: Request, res: Response) => {
  try {
    const clientId = getTargetClientId(req);
    const isForeman = req.user?.role === 'foreman';
    const id = parseInt(req.params['id'] as string, 10);
    if (isNaN(id)) {
      res.status(400).json({ error: 'Некорректный ID записи' });
      return;
    }

    const existing = await prisma.scheduleDateEntry.findFirst({
      where: {
        id,
        clientId,
        ...(isForeman ? { employee: { foremanId: req.user?.id } } : {}),
      },
    });
    if (!existing) {
      res.status(404).json({ error: 'Запись не найдена' });
      return;
    }

    await prisma.scheduleDateEntry.delete({ where: { id } });
    res.json({ success: true });
  } catch (err) {
    console.error('Delete leave error:', err);
    res.status(500).json({ error: 'Ошибка удаления записи' });
  }
});

/**
 * 9. Client Settings
 */
clientRouter.get('/settings', async (req: Request, res: Response) => {
  try {
    const clientId = getTargetClientId(req);
    const client = await prisma.client.findUnique({
      where: { id: clientId },
      select: {
        id: true,
        name: true,
        username: true,
        logoUrl: true,
        defaultShifts: true,
        positions: true,
        autoDeductLunch: true,
        trialEndsAt: true,
        tariffMode: true,
        legalName: true,
        taxId: true,
        billingAddress: true,
        billingEmail: true,
        billingPhone: true,
      },
    });

    const normalizedPositions = normalizePositionsList(client?.positions);

    res.json({
      success: true,
      settings: client ? { ...client, positions: normalizedPositions } : null,
      name: client?.name,
      logoUrl: client?.logoUrl,
      defaultShifts: client?.defaultShifts,
      positions: normalizedPositions,
      autoDeductLunch: client?.autoDeductLunch,
    });
  } catch (err) {
    console.error('Get settings error:', err);
    res.status(500).json({ error: 'Ошибка получения настроек' });
  }
});

clientRouter.post('/settings', requireRole('client'), async (req: Request, res: Response) => {
  try {
    const clientId = getTargetClientId(req);
    const {
      name,
      defaultShifts,
      positions,
      autoDeductLunch,
      legalName,
      taxId,
      billingAddress,
      billingEmail,
      billingPhone,
    } = req.body;

    const updated = await prisma.client.update({
      where: { id: clientId },
      data: {
        ...(name ? { name } : {}),
        ...(defaultShifts ? { defaultShifts } : {}),
        ...(Array.isArray(positions) ? { positions: normalizePositionsList(positions) } : {}),
        ...(autoDeductLunch !== undefined ? { autoDeductLunch } : {}),
        ...(legalName !== undefined ? { legalName: legalName?.trim() || null } : {}),
        ...(taxId !== undefined ? { taxId: taxId?.trim() || null } : {}),
        ...(billingAddress !== undefined ? { billingAddress: billingAddress?.trim() || null } : {}),
        ...(billingEmail !== undefined ? { billingEmail: billingEmail?.trim() || null } : {}),
        ...(billingPhone !== undefined ? { billingPhone: billingPhone?.trim() || null } : {}),
      },
    });

    res.json({ success: true, settings: updated });
  } catch (err) {
    console.error('Update settings error:', err);
    res.status(500).json({ error: 'Ошибка сохранения настроек' });
  }
});

clientRouter.post('/settings/logo', requireRole('client'), async (req: Request, res: Response) => {
  try {
    const clientId = getTargetClientId(req);
    const { logoUrl } = req.body;

    const updated = await prisma.client.update({
      where: { id: clientId },
      data: { logoUrl: logoUrl || null },
    });

    res.json({ success: true, logoUrl: updated.logoUrl });
  } catch (err) {
    console.error('Update logo error:', err);
    res.status(500).json({ error: 'Ошибка сохранения логотипа' });
  }
});

/**
 * 10. Logs: Recent & Quick/Manual entry
 */
clientRouter.get('/logs/recent', async (req: Request, res: Response) => {
  try {
    const clientId = getTargetClientId(req);
    const logs = await prisma.timeLog.findMany({
      where: { clientId },
      include: { employee: { select: { id: true, empId: true, name: true } } },
      orderBy: { dateTime: 'desc' },
      take: 100,
    });

    let todayStats: any = null;
    try {
      const now = new Date();
      const todayStr = getJerusalemParts(now).dateStr;
      const todayStart = jerusalemDateTimeToDate(todayStr, '00:00');
      const yesterdayStart = jerusalemDateTimeToDate(addDays(todayStr, -1), '00:00');

      const [reportResult, todayLogs] = await Promise.all([
        computeClientReportRows(clientId, yesterdayStart, now),
        prisma.timeLog.findMany({
          where: {
            clientId,
            dateTime: { gte: todayStart },
          },
          include: { employee: { select: { id: true, empId: true, name: true } } },
          orderBy: { dateTime: 'desc' },
        }),
      ]);

      const todayRows = reportResult.rows.filter(
        (r) => r.date === todayStr && (!r.entryType || r.entryType === 'shift')
      );

      let totalCompletedHours = 0;
      for (const r of todayRows) {
        totalCompletedHours += r.netHours;
      }

      const completedShiftsCount = todayLogs.filter(
        (l) =>
          (l.action === 'CLOCK_OUT' || l.action === 'AUTO_EXIT') &&
          getJerusalemParts(l.dateTime).dateStr === todayStr
      ).length;

      const clockInsCount = todayLogs.filter(
        (l) => l.action === 'CLOCK_IN' && getJerusalemParts(l.dateTime).dateStr === todayStr
      ).length;

      const manualLogsToday = todayLogs.filter(
        (l) => l.isManual && getJerusalemParts(l.dateTime).dateStr === todayStr
      );

      const topWorkersToday = todayRows
        .map((r) => ({ empId: r.empId, name: r.name, hours: r.netHours }))
        .sort((a, b) => b.hours - a.hours)
        .slice(0, 5);

      todayStats = {
        totalCompletedHours: Number(totalCompletedHours.toFixed(1)),
        completedShiftsCount,
        clockInsCount,
        manualLogsToday,
        topWorkersToday,
      };
    } catch (statErr) {
      console.error('Error computing todayStats in recent logs:', statErr);
    }

    res.json({ success: true, logs, todayStats });
  } catch (err) {
    console.error('Recent logs error:', err);
    res.status(500).json({ error: 'Ошибка получения логов' });
  }
});

clientRouter.post('/logs/quick', async (req: Request, res: Response) => {
  try {
    const clientId = getTargetClientId(req);
    const { empId, action } = req.body;

    const employee = await prisma.employee.findFirst({
      where: { empId, clientId },
    });
    if (!employee) {
      res.status(404).json({ error: 'Сотрудник не найден' });
      return;
    }

    const log = await prisma.timeLog.create({
      data: {
        empId,
        employeeId: employee.id,
        clientId,
        action,
        isManual: true,
        dateTime: new Date(),
      },
    });

    res.json({ success: true, log });
  } catch (err) {
    console.error('Quick log error:', err);
    res.status(500).json({ error: 'Ошибка быстрой отметки' });
  }
});

clientRouter.post('/logs/manual', async (req: Request, res: Response) => {
  try {
    const clientId = getTargetClientId(req);
    const { empId, clockIn, clockOut, notes } = req.body;

    const employee = await prisma.employee.findFirst({
      where: { empId, clientId },
    });
    if (!employee) {
      res.status(404).json({ error: 'Сотрудник не найден' });
      return;
    }

    const inTime = parseClientDateTime(clockIn);
    const outTime = parseClientDateTime(clockOut);

    if (outTime <= inTime) {
      res.status(400).json({ error: 'Время окончания смены должно быть позже времени начала' });
      return;
    }

    const logIn = await prisma.timeLog.create({
      data: {
        empId,
        employeeId: employee.id,
        clientId,
        action: 'CLOCK_IN',
        dateTime: inTime,
        isManual: true,
      },
    });

    const logOut = await prisma.timeLog.create({
      data: {
        empId,
        employeeId: employee.id,
        clientId,
        action: 'CLOCK_OUT',
        dateTime: outTime,
        isManual: true,
      },
    });

    if (notes && typeof notes === 'string' && notes.trim()) {
      const dStr = getJerusalemParts(inTime).dateStr;
      const existingNote = await prisma.dailyNote.findFirst({
        where: { clientId, empId, date: dStr },
      });
      if (existingNote) {
        await prisma.dailyNote.update({
          where: { id: existingNote.id },
          data: { noteText: notes.trim() },
        });
      } else {
        await prisma.dailyNote.create({
          data: {
            clientId,
            empId,
            employeeId: employee.id,
            date: dStr,
            noteText: notes.trim(),
            expense: 0,
          },
        });
      }
    }

    res.json({ success: true, logIn, logOut });
  } catch (err) {
    console.error('Manual log error:', err);
    res.status(500).json({ error: 'Ошибка ручного добавления смены' });
  }
});

clientRouter.put('/logs/manual', async (req: Request, res: Response) => {
  try {
    const clientId = getTargetClientId(req);
    const { empId, clockIn, clockOut, notes, logIds } = req.body;

    const employee = await prisma.employee.findFirst({
      where: { empId, clientId },
    });
    if (!employee) {
      res.status(404).json({ error: 'Сотрудник не найден' });
      return;
    }

    const inTime = parseClientDateTime(clockIn);
    const outTime = parseClientDateTime(clockOut);

    if (outTime <= inTime) {
      res.status(400).json({ error: 'Время окончания смены должно быть позже времени начала' });
      return;
    }

    if (Array.isArray(logIds) && logIds.length >= 2) {
      const logs = await prisma.timeLog.findMany({
        where: { id: { in: logIds }, clientId, empId },
        orderBy: { dateTime: 'asc' },
      });
      const inLog = logs.find((l) => l.action === 'CLOCK_IN') || logs[0];
      const outLog =
        logs.find((l) => l.action === 'CLOCK_OUT' || l.action === 'AUTO_EXIT') ||
        logs[logs.length - 1];

      if (inLog) {
        await prisma.timeLog.update({
          where: { id: inLog.id },
          data: { dateTime: inTime, isManual: true },
        });
      }
      if (outLog && outLog.id !== inLog?.id) {
        await prisma.timeLog.update({
          where: { id: outLog.id },
          data: { dateTime: outTime, isManual: true },
        });
      }

      // Delete any extraneous intermediate/duplicate logs that belonged to this shift session
      const extraLogs = logs.filter((l) => l.id !== inLog?.id && l.id !== outLog?.id);
      if (extraLogs.length > 0) {
        await prisma.timeLog.deleteMany({
          where: { id: { in: extraLogs.map((l) => l.id) } },
        });
      }
    } else if (Array.isArray(logIds) && logIds.length === 1) {
      const existing = await prisma.timeLog.findFirst({
        where: { id: logIds[0], clientId, empId },
      });
      if (existing) {
        await prisma.timeLog.update({
          where: { id: existing.id },
          data: { dateTime: inTime, action: 'CLOCK_IN', isManual: true },
        });
        await prisma.timeLog.create({
          data: {
            empId,
            employeeId: employee.id,
            clientId,
            action: 'CLOCK_OUT',
            dateTime: outTime,
            isManual: true,
          },
        });
      }
    } else {
      await prisma.timeLog.create({
        data: {
          empId,
          employeeId: employee.id,
          clientId,
          action: 'CLOCK_IN',
          dateTime: inTime,
          isManual: true,
        },
      });
      await prisma.timeLog.create({
        data: {
          empId,
          employeeId: employee.id,
          clientId,
          action: 'CLOCK_OUT',
          dateTime: outTime,
          isManual: true,
        },
      });
    }

    if (typeof notes === 'string') {
      const dStr = getJerusalemParts(inTime).dateStr;
      const existingNote = await prisma.dailyNote.findFirst({
        where: { clientId, empId, date: dStr },
      });
      if (notes.trim()) {
        if (existingNote) {
          await prisma.dailyNote.update({
            where: { id: existingNote.id },
            data: { noteText: notes.trim() },
          });
        } else {
          await prisma.dailyNote.create({
            data: {
              clientId,
              empId,
              employeeId: employee.id,
              date: dStr,
              noteText: notes.trim(),
              expense: 0,
            },
          });
        }
      } else if (existingNote) {
        await prisma.dailyNote.delete({
          where: { id: existingNote.id },
        });
      }
    }

    res.json({ success: true });
  } catch (err) {
    console.error('Edit manual shift error:', err);
    res.status(500).json({ error: 'Ошибка обновления смены' });
  }
});

clientRouter.delete('/logs/manual', async (req: Request, res: Response) => {
  try {
    const clientId = getTargetClientId(req);
    const { logIds, empId, date, leaveId } = req.body || {};

    let deletedCount = 0;
    if (typeof leaveId === 'number' && leaveId > 0) {
      const result = await prisma.scheduleDateEntry.deleteMany({
        where: { id: leaveId, clientId },
      });
      deletedCount = result.count;
    } else if (Array.isArray(logIds) && logIds.length > 0) {
      const result = await prisma.timeLog.deleteMany({
        where: { id: { in: logIds }, clientId },
      });
      deletedCount = result.count;
    } else if (empId && date) {
      const dayStart = jerusalemDateTimeToDate(date, '00:00');
      const dayEnd = jerusalemDateTimeToDate(addDays(date, 1), '12:00');
      const result = await prisma.timeLog.deleteMany({
        where: {
          clientId,
          empId,
          dateTime: { gte: dayStart, lte: dayEnd },
        },
      });
      deletedCount = result.count;
    }

    res.json({ success: true, count: deletedCount });
  } catch (err) {
    console.error('Delete shift error:', err);
    res.status(500).json({ error: 'Ошибка удаления смены' });
  }
});

/**
 * 11. Core Hours & Report Calculation Logic
 */
export async function computeClientReportRows(
  clientId: string,
  startDateInput: Date,
  endDateInput: Date,
  foremanId?: string,
  empId?: string,
  onlyGlobal?: boolean
): Promise<{ rows: ReportRow[]; clientName: string; logoUrl: string | null }> {
  const client = await prisma.client.findUnique({
    where: { id: clientId },
    select: { name: true, logoUrl: true, autoDeductLunch: true, defaultShifts: true },
  });

  const shiftsConfig = (client?.defaultShifts as unknown as ClientShiftsConfig) || {
    morning: { start: '07:00', end: '16:00' },
    evening: { start: '16:00', end: '00:00' },
    night: { start: '22:00', end: '06:00' },
  };

  const nightStart = shiftsConfig.night?.start || '22:00';
  const nightEnd = shiftsConfig.night?.end || '06:00';
  const shabbatEnter = shiftsConfig.shabbatEnter || '16:00';
  const overtimeThreshold = Number(shiftsConfig.overtimeThreshold) > 0 ? Number(shiftsConfig.overtimeThreshold) : 9;
  const autoDeductLunch = client?.autoDeductLunch ?? false;

  const whereEmp: any = { clientId };
  if (foremanId) whereEmp.foremanId = foremanId;
  if (empId) whereEmp.empId = empId;
  if (onlyGlobal) {
    whereEmp.isGlobal = true;
    whereEmp.contractMonthlyHours = { gt: 0 };
  }

  const startParts = getJerusalemParts(startDateInput);
  const endParts = getJerusalemParts(endDateInput);
  const startDateStr = startParts.dateStr;
  const endDateStr = endParts.dateStr;

  const qStart = jerusalemDateTimeToDate(startDateStr, '00:00');
  const qEnd = jerusalemDateTimeToDate(addDays(endDateStr, 1), '23:59');

  const employees = await prisma.employee.findMany({
    where: whereEmp,
    include: {
      logs: {
        where: { dateTime: { gte: qStart, lte: qEnd } },
        orderBy: { dateTime: 'asc' },
      },
      dailyNotes: {
        where: {
          date: {
            gte: startDateStr,
            lte: endDateStr,
          },
        },
      },
      dateScheduleEntries: {
        where: {
          date: {
            gte: startDateStr,
            lte: endDateStr,
          },
          entryType: {
            in: ['vacation', 'sick', 'training'],
          },
        },
        orderBy: { date: 'asc' },
      },
    },
  });

  const todayJerusalemStr = getJerusalemParts(new Date()).dateStr;

  interface TrackedSession extends WorkSession {
    inLogId: number;
    outLogId?: number;
    isManual: boolean;
    allLogIds: number[];
  }

  const reportRows: ReportRow[] = [];

  for (const emp of employees) {
    // 1. Group logs into sessions (In -> Out)
    const sessions: TrackedSession[] = [];
    let currentInLog: { id: number; dateTime: Date; isManual: boolean; allLogIds: number[] } | null = null;

    for (const log of emp.logs) {
      if (log.action === 'CLOCK_IN' || (log.action === 'AUTO_RESUME' && !currentInLog)) {
        if (!currentInLog) {
          currentInLog = {
            id: log.id,
            dateTime: log.dateTime,
            isManual: !!log.isManual,
            allLogIds: [log.id],
          };
        } else {
          // If an unclosed CLOCK_IN already exists:
          // If the new one is manual and previous was not, prioritize the manual record.
          // Otherwise, retain the earlier CLOCK_IN as the start of work, tracking all IDs.
          if (log.isManual && !currentInLog.isManual) {
            currentInLog = {
              id: log.id,
              dateTime: log.dateTime,
              isManual: true,
              allLogIds: [...currentInLog.allLogIds, log.id],
            };
          } else {
            currentInLog.allLogIds.push(log.id);
          }
        }
      } else if (log.action === 'AUTO_PAUSE' || log.action === 'AUTO_RESUME') {
        if (currentInLog) {
          currentInLog.allLogIds.push(log.id);
        }
      } else if (log.action === 'CLOCK_OUT' || log.action === 'AUTO_EXIT') {
        if (currentInLog) {
          sessions.push({
            clockIn: currentInLog.dateTime,
            clockOut: log.dateTime,
            inLogId: currentInLog.id,
            outLogId: log.id,
            isManual: currentInLog.isManual || !!log.isManual,
            allLogIds: [...currentInLog.allLogIds, log.id],
          });
          currentInLog = null;
        }
      }
    }

    // 2. Group sessions by calendar date in Asia/Jerusalem
    const sessionsByDate: Record<string, TrackedSession[]> = {};
    for (const s of sessions) {
      const parts = getJerusalemParts(s.clockIn);
      const d = parts.dateStr;
      if (d < startDateStr || d > endDateStr) continue;
      if (!sessionsByDate[d]) sessionsByDate[d] = [];
      sessionsByDate[d].push(s);
    }

    // 3. Notes grouped by date (with createdAt for multi-shift matching)
    const rawNotesByDate: Record<string, Array<{ text: string; createdAt: Date }>> = {};
    for (const n of emp.dailyNotes) {
      if (!n.noteText) continue;
      const clean = n.noteText.trim();
      if (!clean) continue;
      if (!rawNotesByDate[n.date]) rawNotesByDate[n.date] = [];
      rawNotesByDate[n.date]!.push({ text: clean, createdAt: n.createdAt });
    }

    const empShifts = (emp.shifts as unknown as ClientShiftsConfig) || shiftsConfig;
    const empNightStart = empShifts?.night?.start || nightStart;
    const empNightEnd = empShifts?.night?.end || nightEnd;
    const empShabbatEnter = empShifts?.shabbatEnter || shabbatEnter;
    const empOvertimeThreshold =
      Number(empShifts?.overtimeThreshold) > 0
        ? Number(empShifts.overtimeThreshold)
        : overtimeThreshold;

    // 4. Calculate for each date (creating a separate ReportRow for each shift / repeat call-out)
    for (const [dateStr, daySessions] of Object.entries(sessionsByDate)) {
      const sortedDaySessions = [...daySessions].sort(
        (a, b) => a.clockIn.getTime() - b.clockIn.getTime()
      );
      const sessionCalcs = calculateDailySessionsBreakdown(
        sortedDaySessions,
        autoDeductLunch,
        empNightStart,
        empNightEnd,
        empShabbatEnter,
        empOvertimeThreshold
      );

      // Assign notes to their corresponding session on this date
      const dateNotes = rawNotesByDate[dateStr] || [];
      const notesPerSession: string[][] = sortedDaySessions.map(() => []);
      for (const item of dateNotes) {
        let targetIdx = 0;
        if (sortedDaySessions.length > 1) {
          for (let k = sortedDaySessions.length - 1; k >= 0; k--) {
            if (item.createdAt.getTime() >= sortedDaySessions[k]!.clockIn.getTime() - 10 * 60000) {
              targetIdx = k;
              break;
            }
          }
        }
        if (!notesPerSession[targetIdx]!.includes(item.text)) {
          notesPerSession[targetIdx]!.push(item.text);
        }
      }

      for (let sIdx = 0; sIdx < sortedDaySessions.length; sIdx++) {
        const s = sortedDaySessions[sIdx]!;
        const sc = sessionCalcs[sIdx]!;
        const sessionNotes = [...(notesPerSession[sIdx] || [])];

        if (sc.isCallout) {
          const calloutTag = `Повторный вызов (Смена #${sc.sessionIndex})`;
          const alreadyHasTag = sessionNotes.some(
            (nt) =>
              nt.includes('Повторный вызов') ||
              nt.includes('Repeat Call-out') ||
              nt.includes('קריאה חוזרת')
          );
          if (!alreadyHasTag) {
            sessionNotes.unshift(calloutTag);
          }
        }

        reportRows.push({
          empId: emp.empId,
          name: emp.name,
          date: dateStr,
          dayOfWeek: getDayOfWeek(dateStr, 'he'),
          firstIn: sc.firstIn,
          lastOut: sc.lastOut,
          grossHours: sc.grossHours,
          lunchDeducted: sc.lunchDeductedHours,
          netHours: sc.netHours,
          nightHours: sc.nightHours,
          saturdayHours: sc.saturdayHours,
          overtimeHours: sc.overtimeHours,
          overtime125Hours: sc.overtime125Hours,
          overtime150Hours: sc.overtime150Hours,
          notes: sessionNotes.join(' • '),
          isManual: s.isManual,
          logIds: s.allLogIds,
          sessionsCount: sortedDaySessions.length,
          sessionIndex: sc.sessionIndex,
          isCallout: sc.isCallout,
          entryType: 'shift',
        });
      }
    }

    // 5. Add Vacation, Sick Leave, and Training entries within [startDateStr, endDateStr]
    for (const leave of emp.dateScheduleEntries || []) {
      const baseLabel =
        leave.entryType === 'vacation'
          ? 'Отпуск'
          : leave.entryType === 'sick'
            ? 'Больничный'
            : 'День обучения';
      const customNote = (leave.note || '').trim();
      const noteParts = [baseLabel];
      if (customNote) noteParts.push(customNote);
      const creditedHours = Math.round((leave.hours || 0) * 100) / 100;

      reportRows.push({
        empId: emp.empId,
        name: emp.name,
        date: leave.date,
        dayOfWeek: getDayOfWeek(leave.date, 'he'),
        firstIn: '—',
        lastOut: '—',
        grossHours: creditedHours,
        lunchDeducted: 0,
        netHours: creditedHours,
        nightHours: 0,
        saturdayHours: 0,
        overtimeHours: 0,
        overtime125Hours: 0,
        overtime150Hours: 0,
        notes: noteParts.join(' • '),
        isManual: true,
        entryType: leave.entryType as 'vacation' | 'sick' | 'training',
        leaveId: leave.id,
        isPlannedFuture: leave.date > todayJerusalemStr,
        sessionsCount: 1,
        sessionIndex: 1,
        isCallout: false,
      });
    }
  }

  // Sort by date asc, empId asc, sessionIndex asc
  reportRows.sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      a.empId.localeCompare(b.empId) ||
      (a.sessionIndex || 1) - (b.sessionIndex || 1)
  );

  return {
    rows: reportRows,
    clientName: client?.name || 'Company',
    logoUrl: client?.logoUrl || null,
  };
}

/**
 * Hours JSON report
 */
clientRouter.get('/hours', async (req: Request, res: Response) => {
  try {
    const clientId = getTargetClientId(req);
    const startDateStr = req.query['startDate'] as string;
    const endDateStr = req.query['endDate'] as string;
    const empId = req.query['empId'] as string | undefined;

    const startDate = startDateStr ? parseClientDateTime(startDateStr) : new Date(Date.now() - 30 * 86400000);
    const endDate = endDateStr ? parseClientDateTime(endDateStr) : new Date();

    const isForeman = req.user?.role === 'foreman';
    const foremanId = isForeman ? req.user?.id : undefined;

    const { rows, clientName } = await computeClientReportRows(
      clientId,
      startDate,
      endDate,
      foremanId,
      empId
    );

    // Also compute global employee contract progress for the selected period month
    const globalEmployees = await prisma.employee.findMany({
      where: {
        clientId,
        isGlobal: true,
        contractMonthlyHours: { gt: 0 },
        ...(foremanId ? { foremanId } : {}),
        ...(empId ? { empId } : {}),
      },
      include: { schedules: true },
    });

    const periodMonth = getJerusalemParts(endDate).dateStr.slice(0, 7);
    const globalSummaries = globalEmployees.map((emp) => {
      const workedInPeriod = rows
        .filter((r) => r.empId === emp.empId && r.date.startsWith(periodMonth))
        .reduce((acc, r) => acc + r.netHours, 0);
      const status = evaluateGlobalMonthlyStatus({
        workedHours: workedInPeriod,
        contractMonthlyHours: emp.contractMonthlyHours!,
        periodMonth,
        schedules: emp.schedules,
      });
      return {
        empId: emp.empId,
        name: emp.name,
        ...status,
      };
    });

    res.json({
      success: true,
      clientName,
      startDate: startDate.toISOString(),
      endDate: endDate.toISOString(),
      hours: rows,
      globalSummaries,
    });
  } catch (err) {
    console.error('Hours report error:', err);
    res.status(500).json({ error: 'Ошибка формирования отчёта по часам' });
  }
});

/**
 * Server-generated CSV Report
 */
clientRouter.get('/reports/csv', async (req: Request, res: Response) => {
  try {
    const clientId = getTargetClientId(req);
    const startDateStr = req.query['startDate'] as string;
    const endDateStr = req.query['endDate'] as string;
    const empId = req.query['empId'] as string | undefined;

    const startDate = startDateStr ? parseClientDateTime(startDateStr) : new Date(Date.now() - 30 * 86400000);
    const endDate = endDateStr ? parseClientDateTime(endDateStr) : new Date();

    const isForeman = req.user?.role === 'foreman';
    const foremanId = isForeman ? req.user?.id : undefined;

    const { rows, clientName } = await computeClientReportRows(
      clientId,
      startDate,
      endDate,
      foremanId,
      empId
    );

    const lang = (req.query['lang'] as string) || 'he';
    const csvData = generateCsvReport(rows, clientName, lang);
    const filename = `Report_${clientName.replace(/[^a-zA-Z0-9_-]/g, '_')}_${startDate.toISOString().slice(0, 10)}.csv`;

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(csvData);
  } catch (err) {
    console.error('CSV report error:', err);
    res.status(500).json({ error: 'Ошибка генерации CSV' });
  }
});

/**
 * Server-generated PDF Report
 */
clientRouter.get('/reports/pdf', async (req: Request, res: Response) => {
  try {
    const clientId = getTargetClientId(req);
    const startDateStr = req.query['startDate'] as string;
    const endDateStr = req.query['endDate'] as string;
    const empId = req.query['empId'] as string | undefined;

    const startDate = startDateStr ? parseClientDateTime(startDateStr) : new Date(Date.now() - 30 * 86400000);
    const endDate = endDateStr ? parseClientDateTime(endDateStr) : new Date();

    const isForeman = req.user?.role === 'foreman';
    const foremanId = isForeman ? req.user?.id : undefined;

    const { rows, clientName, logoUrl } = await computeClientReportRows(
      clientId,
      startDate,
      endDate,
      foremanId,
      empId
    );

    const lang = (req.query['lang'] as string) || 'he';
    const sDate = startDateStr || startDate.toISOString().slice(0, 10);
    const eDate = endDateStr || endDate.toISOString().slice(0, 10);
    const periodTitle = `${formatIsoToDisplayDate(sDate)} - ${formatIsoToDisplayDate(eDate)}`;
    let singleEmpName: string | null = null;
    if (empId) {
      singleEmpName = rows.find((r) => r.empId === empId)?.name || null;
      if (!singleEmpName) {
        const empRecord = await prisma.employee.findFirst({
          where: { empId, clientId },
          select: { name: true },
        });
        singleEmpName = empRecord?.name || null;
      }
    }
    const pdfBytes = await generatePdfReport(rows, clientName, periodTitle, logoUrl, lang, singleEmpName);
    const filename = `Report_${(singleEmpName || clientName).replace(/[^a-zA-Z0-9_-]/g, '_')}_${sDate}.pdf`;

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(Buffer.from(pdfBytes));
  } catch (err) {
    console.error('PDF report error:', err);
    res.status(500).json({ error: 'Ошибка генерации PDF' });
  }
});

/**
 * 12. Notes & Expenses
 */
clientRouter.get('/notes', async (req: Request, res: Response) => {
  try {
    const clientId = getTargetClientId(req);
    const date = (req.query['date'] as string) || getJerusalemParts(new Date()).dateStr;

    const notes = await prisma.dailyNote.findMany({
      where: { clientId, date },
      include: { employee: { select: { empId: true, name: true } } },
    });

    res.json({ success: true, notes });
  } catch (err) {
    console.error('Get notes error:', err);
    res.status(500).json({ error: 'Ошибка получения заметок' });
  }
});

clientRouter.post('/notes', async (req: Request, res: Response) => {
  try {
    const clientId = getTargetClientId(req);
    const { empId, date, noteText, expense } = req.body;

    const employee = await prisma.employee.findFirst({
      where: { empId, clientId },
    });

    const note = await prisma.dailyNote.create({
      data: {
        clientId,
        empId,
        employeeId: employee?.id || null,
        date,
        noteText,
        expense: expense ? parseFloat(expense) : 0,
      },
    });

    res.json({ success: true, note });
  } catch (err) {
    console.error('Create note error:', err);
    res.status(500).json({ error: 'Ошибка сохранения заметки' });
  }
});

/**
 * -------------------------------------------------------------
 * 13. WORK SITES (ОБЪЕКТЫ / РАБОЧИЕ МЕСТА)
 * -------------------------------------------------------------
 */

// List sites with employee counts and assigned employees
clientRouter.get('/sites', requireRole('client', 'foreman'), async (req: Request, res: Response) => {
  try {
    const clientId = getTargetClientId(req);
    const sites = await prisma.workSite.findMany({
      where: { clientId },
      include: {
        employees: {
          include: {
            employee: {
              select: { id: true, empId: true, name: true },
            },
          },
        },
        _count: {
          select: { employees: true },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    res.json({ success: true, sites });
  } catch (err) {
    console.error('List sites error:', err);
    res.status(500).json({ error: 'Ошибка получения списка объектов' });
  }
});

const siteSchema = z.object({
  name: z.string().min(2),
  address: z.string().optional().nullable(),
  lat: z.number(),
  lng: z.number(),
  radius: z.number().int().min(10).default(100),
  employeeIds: z.array(z.number()).optional(),
});

// Create site
clientRouter.post('/sites', requireRole('client', 'foreman'), async (req: Request, res: Response) => {
  try {
    const clientId = getTargetClientId(req);
    const data = siteSchema.parse(req.body);

    const site = await prisma.workSite.create({
      data: {
        clientId,
        name: data.name,
        address: data.address || null,
        lat: data.lat,
        lng: data.lng,
        radius: data.radius,
      },
      include: {
        employees: {
          include: { employee: true },
        },
      },
    });

    if (data.employeeIds && data.employeeIds.length > 0) {
      await prisma.employeeSite.createMany({
        data: data.employeeIds.map((empDbId) => ({
          employeeId: empDbId,
          siteId: site.id,
        })),
      });
    }

    res.json({ success: true, site });
  } catch (err) {
    if (err instanceof z.ZodError) {
      res.status(400).json({ error: 'Заполните данные объекта корректно' });
      return;
    }
    console.error('Create site error:', err);
    res.status(500).json({ error: 'Ошибка создания объекта' });
  }
});

// Update site
clientRouter.put('/sites/:id', requireRole('client', 'foreman'), async (req: Request, res: Response) => {
  try {
    const clientId = getTargetClientId(req);
    const id = req.params['id'] as string;
    const { name, address, lat, lng, radius, employeeIds } = req.body;

    const existing = await prisma.workSite.findFirst({ where: { id, clientId } });
    if (!existing) {
      res.status(404).json({ error: 'Объект не найден' });
      return;
    }

    const updated = await prisma.workSite.update({
      where: { id },
      data: {
        ...(name ? { name } : {}),
        ...(address !== undefined ? { address } : {}),
        ...(typeof lat === 'number' ? { lat } : {}),
        ...(typeof lng === 'number' ? { lng } : {}),
        ...(typeof radius === 'number' ? { radius } : {}),
      },
    });

    if (employeeIds !== undefined && Array.isArray(employeeIds)) {
      await prisma.employeeSite.deleteMany({ where: { siteId: id } });
      if (employeeIds.length > 0) {
        await prisma.employeeSite.createMany({
          data: employeeIds.map((empDbId: number) => ({
            employeeId: empDbId,
            siteId: id,
          })),
        });
      }
    }

    res.json({ success: true, site: updated });
  } catch (err) {
    console.error('Update site error:', err);
    res.status(500).json({ error: 'Ошибка обновления объекта' });
  }
});

// Delete site
clientRouter.delete('/sites/:id', requireRole('client', 'foreman'), async (req: Request, res: Response) => {
  try {
    const clientId = getTargetClientId(req);
    const id = req.params['id'] as string;

    const existing = await prisma.workSite.findFirst({ where: { id, clientId } });
    if (!existing) {
      res.status(404).json({ error: 'Объект не найден' });
      return;
    }

    await prisma.workSite.delete({ where: { id } });
    res.json({ success: true });
  } catch (err) {
    console.error('Delete site error:', err);
    res.status(500).json({ error: 'Ошибка удаления объекта' });
  }
});

// Assign employees to site
clientRouter.post('/sites/:id/employees', requireRole('client', 'foreman'), async (req: Request, res: Response) => {
  try {
    const clientId = getTargetClientId(req);
    const id = req.params['id'] as string;
    const { employeeIds } = req.body;

    const existing = await prisma.workSite.findFirst({ where: { id, clientId } });
    if (!existing) {
      res.status(404).json({ error: 'Объект не найден' });
      return;
    }

    if (!Array.isArray(employeeIds)) {
      res.status(400).json({ error: 'employeeIds должен быть массивом' });
      return;
    }

    await prisma.employeeSite.deleteMany({ where: { siteId: id } });
    if (employeeIds.length > 0) {
      await prisma.employeeSite.createMany({
        data: employeeIds.map((empDbId: number) => ({
          employeeId: empDbId,
          siteId: id,
        })),
      });
    }

    res.json({ success: true });
  } catch (err) {
    console.error('Assign employees to site error:', err);
    res.status(500).json({ error: 'Ошибка назначения сотрудников на объект' });
  }
});

/**
 * Address Geocoding Search (OpenStreetMap Nominatim)
 */
clientRouter.get('/geocode', requireRole('client', 'foreman'), async (req: Request, res: Response) => {
  try {
    const q = req.query['q'] as string;
    if (!q || !q.trim()) {
      res.json({ success: true, results: [] });
      return;
    }
    const url = `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(q.trim())}&limit=6&addressdetails=1`;
    const resp = await fetch(url, {
      headers: {
        'User-Agent': 'WorkTimeTracker/1.0 (contact@worktimetracker.local)',
        'Accept-Language': 'he,ru,en,ar',
      },
    });
    if (!resp.ok) {
      res.json({ success: true, results: [] });
      return;
    }
    const data: any = await resp.json();
    const results = (Array.isArray(data) ? data : []).map((item: any) => ({
      lat: parseFloat(item.lat),
      lng: parseFloat(item.lon),
      displayName: item.display_name,
    }));
    res.json({ success: true, results });
  } catch (err) {
    console.error('Geocode search error:', err);
    res.json({ success: true, results: [] });
  }
});

/**
 * 15. Invoices & Israeli Tax Documents (Client Self-Service)
 */
clientRouter.get('/invoices', requireRole('client'), async (req: Request, res: Response) => {
  try {
    const clientId = getTargetClientId(req);
    const invoices = await prisma.invoice.findMany({
      where: { clientId },
      orderBy: { periodMonth: 'desc' },
    });

    const settings = await prisma.saaSSettings.findFirst();
    const vatRate = settings?.vatRate ?? 17.0;

    res.json({
      success: true,
      invoices,
      vatRate,
      provider: settings?.invoiceProvider || 'morning',
    });
  } catch (err) {
    console.error('Get client invoices error:', err);
    res.status(500).json({ error: 'Ошибка загрузки счетов' });
  }
});

clientRouter.post('/invoices/:id/pay', requireRole('client'), async (req: Request, res: Response) => {
  try {
    const clientId = getTargetClientId(req);
    const id = req.params['id'] as string;

    const invoice = await prisma.invoice.findFirst({
      where: { id, clientId },
    });

    if (!invoice) {
      res.status(404).json({ error: 'Счёт не найден' });
      return;
    }

    if (invoice.status === 'paid') {
      res.status(400).json({ error: 'Счёт уже оплачен' });
      return;
    }

    const origin = req.headers.origin || (req.headers.referer ? new URL(req.headers.referer).origin : undefined);
    const result = await IsraeliInvoiceService.createPaymentLink(invoice.id, origin);

    res.json({ success: true, ...result });
  } catch (err: any) {
    console.error('Create payment link error:', err);
    res.status(500).json({ error: err.message || 'Ошибка генерации ссылки на оплату' });
  }
});

/**
 * 16. Payroll & ERP Integrations (Michpal, Shiklolit, Priority, Rivhit, Hilan, Har-Gal, Okez, Excel, API)
 */
async function buildClientPayrollData(clientId: string, monthParam?: string, foremanId?: string) {
  const now = new Date();
  const currentMonth = getJerusalemParts(now).dateStr.slice(0, 7);
  const periodMonth =
    monthParam && /^\d{4}-\d{2}$/.test(monthParam) ? monthParam : currentMonth;

  const [yStr, mStr] = periodMonth.split('-');
  const year = parseInt(yStr!, 10);
  const month = parseInt(mStr!, 10);
  const lastDay = new Date(year, month, 0).getDate();

  const startDate = jerusalemDateTimeToDate(`${periodMonth}-01`, '00:00');
  const endDate = jerusalemDateTimeToDate(
    `${periodMonth}-${String(lastDay).padStart(2, '0')}`,
    '23:59'
  );

  const [reportData, clientRecord, employees, notes] = await Promise.all([
    computeClientReportRows(clientId, startDate, endDate, foremanId),
    prisma.client.findUnique({
      where: { id: clientId },
      select: { name: true, defaultShifts: true, taxId: true, billingEmail: true, billingPhone: true },
    }),
    prisma.employee.findMany({
      where: { clientId, ...(foremanId ? { foremanId } : {}) },
      select: { empId: true, name: true },
    }),
    prisma.dailyNote.findMany({
      where: {
        clientId,
        date: {
          gte: `${periodMonth}-01`,
          lte: `${periodMonth}-${String(lastDay).padStart(2, '0')}`,
        },
      },
      select: { empId: true, expense: true },
    }),
  ]);

  const expensesByEmpId = new Map<string, number>();
  for (const n of notes) {
    if (n.expense && n.expense > 0) {
      expensesByEmpId.set(n.empId, (expensesByEmpId.get(n.empId) || 0) + n.expense);
    }
  }

  const shiftsObj = (clientRecord?.defaultShifts as unknown as ClientShiftsConfig) || {
    morning: { start: '07:00', end: '16:00' },
    evening: { start: '16:00', end: '00:00' },
    night: { start: '22:00', end: '06:00' },
  };

  let payrollConfig: PayrollCodesConfig = {
    ...DEFAULT_PAYROLL_CODES,
    companyCode: clientRecord?.taxId || DEFAULT_PAYROLL_CODES.companyCode,
    ...(shiftsObj.payrollConfig || {}),
  };

  // Ensure an API key exists for the client
  if (!payrollConfig.apiKey) {
    const generatedKey = `tw_${clientId.slice(0, 6)}_${crypto
      .createHash('sha256')
      .update(`${clientId}_payroll_secret`)
      .digest('hex')
      .slice(0, 20)}`;
    payrollConfig = { ...payrollConfig, apiKey: generatedKey };
  }

  const activePayrollSystem: PayrollSystemId = shiftsObj.activePayrollSystem || 'michpal';
  const summaries = aggregateMonthlyPayroll(reportData.rows, expensesByEmpId, employees);

  return {
    periodMonth,
    clientName: reportData.clientName,
    activePayrollSystem,
    payrollConfig,
    summaries,
    dailyRows: reportData.rows,
    shiftsObj,
  };
}

clientRouter.get('/integrations/preview', async (req: Request, res: Response) => {
  try {
    const clientId = getTargetClientId(req);
    const isForeman = req.user?.role === 'foreman';
    const monthParam = req.query['month'] as string | undefined;

    const data = await buildClientPayrollData(
      clientId,
      monthParam,
      isForeman ? req.user?.id : undefined
    );

    res.json({
      success: true,
      periodMonth: data.periodMonth,
      clientName: data.clientName,
      activePayrollSystem: data.activePayrollSystem,
      payrollConfig: data.payrollConfig,
      summaries: data.summaries,
    });
  } catch (err) {
    console.error('Integrations preview error:', err);
    res.status(500).json({ error: 'Ошибка загрузки данных интеграций' });
  }
});

clientRouter.post('/integrations/config', requireRole('client'), async (req: Request, res: Response) => {
  try {
    const clientId = getTargetClientId(req);
    const { activePayrollSystem, payrollConfig, regenerateApiKey } = req.body;

    const clientRecord = await prisma.client.findUnique({
      where: { id: clientId },
      select: { defaultShifts: true },
    });

    const currentShifts = (clientRecord?.defaultShifts as unknown as ClientShiftsConfig) || {
      morning: { start: '07:00', end: '16:00' },
      evening: { start: '16:00', end: '00:00' },
      night: { start: '22:00', end: '06:00' },
    };

    const mergedConfig: PayrollCodesConfig = {
      ...DEFAULT_PAYROLL_CODES,
      ...(currentShifts.payrollConfig || {}),
      ...(payrollConfig || {}),
    };

    if (regenerateApiKey || !mergedConfig.apiKey) {
      mergedConfig.apiKey = `tw_${clientId.slice(0, 6)}_${crypto.randomBytes(12).toString('hex')}`;
    }

    const updatedShifts: ClientShiftsConfig = {
      ...currentShifts,
      activePayrollSystem: (activePayrollSystem as PayrollSystemId) || currentShifts.activePayrollSystem || 'michpal',
      payrollConfig: mergedConfig,
    };

    await prisma.client.update({
      where: { id: clientId },
      data: { defaultShifts: updatedShifts as any },
    });

    res.json({
      success: true,
      activePayrollSystem: updatedShifts.activePayrollSystem,
      payrollConfig: mergedConfig,
    });
  } catch (err) {
    console.error('Save integrations config error:', err);
    res.status(500).json({ error: 'Ошибка сохранения настроек интеграции' });
  }
});

clientRouter.get('/integrations/export', async (req: Request, res: Response) => {
  try {
    const clientId = getTargetClientId(req);
    const isForeman = req.user?.role === 'foreman';
    const monthParam = req.query['month'] as string | undefined;
    const systemParam = (req.query['system'] as PayrollSystemId) || undefined;

    const data = await buildClientPayrollData(
      clientId,
      monthParam,
      isForeman ? req.user?.id : undefined
    );

    const targetSystem: PayrollSystemId = systemParam || data.activePayrollSystem || 'michpal';
    const exported = generatePayrollExportFile({
      system: targetSystem,
      periodMonth: data.periodMonth,
      clientName: data.clientName,
      summaries: data.summaries,
      dailyRows: data.dailyRows,
      codes: data.payrollConfig,
    });

    res.setHeader('Content-Type', exported.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${exported.filename}"`);
    res.send(exported.content);
  } catch (err) {
    console.error('Export payroll integration file error:', err);
    res.status(500).json({ error: 'Ошибка выгрузки файла для бухгалтерии' });
  }
});



