import { PDFDocument, rgb, PDFFont, PDFPage } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { ReportRow } from './csvReportService';
import { getArialRegularBytes, getArialBoldBytes } from './fontAssets';
import { formatIsoToDisplayDate, getDayOfWeek, localizeSystemNote } from '@timetracker/shared';

const BidiMirrorMap: Record<string, string> = {
  '(': ')',
  ')': '(',
  '[': ']',
  ']': '[',
  '{': '}',
  '}': '{',
};

/**
 * Normalizes bidirectional text for PDF rendering with Arial Unicode font & @pdf-lib/fontkit.
 *
 * How fontkit shapes bidirectional strings:
 * - When the first script letter in a string is Hebrew/Arabic (`[\u0590-\u05FF\u0600-\u06FF]`),
 *   fontkit sets `plan.direction = 'rtl'` for the ENTIRE string and reverses the full glyph array
 *   at the end of shaping (`glyphs.reverse()`). Without pre-reversing embedded LTR runs
 *   (English words, Latin IDs, numbers, times) and mirroring parentheses, fontkit reverses
 *   `"NaotHaTichon"` into `"nohciTaHtoaN"`, `GPS` into `SPG`, and `4638` into `8364`.
 * - When the first script letter is Latin/Cyrillic (`[A-Za-z\u0400-\u04FF]`), fontkit keeps
 *   `plan.direction = 'ltr'` for the entire string, so any embedded Hebrew phrases must have
 *   their Hebrew words reversed into visual order.
 */
export function formatBidiText(text: string | null | undefined): string {
  if (!text) return '';
  const trimmed = String(text).trim();
  if (!trimmed) return '';

  // Pure LTR text (no Hebrew or Arabic characters): return as-is
  if (!/[\u0590-\u05FF\u0600-\u06FF]/.test(trimmed)) {
    return trimmed;
  }

  const firstScriptChar = trimmed.match(/[\u0590-\u05FF\u0600-\u06FF]|[A-Za-z\u0400-\u04FF]/);
  const isFontkitRtl = firstScriptChar
    ? /[\u0590-\u05FF\u0600-\u06FF]/.test(firstScriptChar[0]!)
    : false;

  if (isFontkitRtl) {
    // Fontkit will reverse the entire string at the end of layout().
    // 1. Mirror brackets/parentheses so they point inwards after fontkit reverses the string.
    const mirrored = trimmed.replace(/[()[\]{}]/g, (ch) => BidiMirrorMap[ch] || ch);
    // 2. Pre-reverse contiguous LTR runs (Latin, Cyrillic, digits, and internal separators)
    //    so that after fontkit reverses the full string, all English/Russian words and numbers
    //    are rendered left-to-right.
    return mirrored.replace(
      /[A-Za-z0-9\u0400-\u04FF]+(?:[\s.:/_+-]+[A-Za-z0-9\u0400-\u04FF]+)*/g,
      (ltrRun) => Array.from(ltrRun).reverse().join('')
    );
  }

  // Fontkit will NOT reverse the string because the first letter is Latin/Cyrillic.
  // Reverse embedded Hebrew runs so they read right-to-left visually.
  return trimmed.replace(
    /[\u0590-\u05FF]+(?:[\s'"״׳,.:/-]+[\u0590-\u05FF]+)*/g,
    (rtlRun) => Array.from(rtlRun).reverse().join('')
  );
}

/**
 * Backwards-compatible alias for formatBidiText
 */
export function toPdfSafe(text: string): string {
  return formatBidiText(text);
}

interface ColumnDef {
  key: keyof ReportRow | 'index' | 'dayOfWeek';
  title: string;
  width: number;
  align?: 'left' | 'center' | 'right';
  bold?: boolean;
}

interface LocaleStrings {
  systemTitle: string;
  reportTitle: string;
  companyLabel: string;
  employeeLabel: string;
  periodLabel: string;
  generatedLabel: string;
  shiftsLabel: string;
  summaryGross: string;
  summaryLunch: string;
  summaryNet: string;
  summaryNight: string;
  summarySat: string;
  summaryOvertime: string;
  workedShiftsBoxLabel: string;
  vacationBoxLabel: string;
  sickBoxLabel: string;
  trainingBoxLabel: string;
  daysUnit: string;
  totalRowLabel: string;
  page: string;
  of: string;
  noData: string;
  hoursUnit: string;
  isRtl: boolean;
  columns: ColumnDef[];
}

const LOCALES: Record<string, LocaleStrings> = {
  he: {
    systemTitle: 'TimeTracker SaaS',
    reportTitle: 'דוח נוכחות ושעות עבודה',
    companyLabel: 'חברה:',
    employeeLabel: 'עובד:',
    periodLabel: 'תקופה:',
    generatedLabel: 'הופק בתאריך:',
    shiftsLabel: 'משמרות:',
    summaryGross: 'סה"כ ברוטו',
    summaryLunch: 'ניכוי הפסקה',
    summaryNet: 'סה"כ נטו',
    summaryNight: 'שעות לילה',
    summarySat: 'שעות שבת',
    summaryOvertime: 'שעות נוספות',
    workedShiftsBoxLabel: 'משמרות עבודה',
    vacationBoxLabel: 'ימי חופשה',
    sickBoxLabel: 'ימי מחלה',
    trainingBoxLabel: 'ימי השתלמות',
    daysUnit: 'ימים',
    totalRowLabel: 'סה"כ',
    page: 'עמוד',
    of: 'מתוך',
    noData: 'אין נתונים לתקופה שנבחרה',
    hoursUnit: 'שעות',
    isRtl: true,
    columns: [
      { key: 'date', title: 'תאריך', width: 72, align: 'center' },
      { key: 'dayOfWeek', title: 'יום', width: 52, align: 'center' },
      { key: 'firstIn', title: 'כניסה', width: 46, align: 'center' },
      { key: 'lastOut', title: 'יציאה', width: 46, align: 'center' },
      { key: 'grossHours', title: 'ברוטו', width: 50, align: 'center' },
      { key: 'lunchDeducted', title: 'הפסקה', width: 50, align: 'center' },
      { key: 'netHours', title: 'נטו', width: 52, align: 'center', bold: true },
      { key: 'nightHours', title: 'לילה', width: 48, align: 'center' },
      { key: 'saturdayHours', title: 'שבת', width: 48, align: 'center' },
      { key: 'overtimeHours', title: 'נוספות', width: 44, align: 'center' },
      { key: 'overtime125Hours', title: '125%', width: 42, align: 'center' },
      { key: 'overtime150Hours', title: '150%', width: 42, align: 'center' },
      { key: 'notes', title: 'הערות', width: 180, align: 'right' },
    ],
  },
  ru: {
    systemTitle: 'TimeTracker SaaS',
    reportTitle: 'Табель учёта рабочего времени',
    companyLabel: 'Компания:',
    employeeLabel: 'Сотрудник:',
    periodLabel: 'Период:',
    generatedLabel: 'Сформирован:',
    shiftsLabel: 'Смен:',
    summaryGross: 'Всего брутто',
    summaryLunch: 'Вычет обеда',
    summaryNet: 'Итого нетто',
    summaryNight: 'Ночные',
    summarySat: 'Суббота',
    summaryOvertime: 'Сверхурочные',
    workedShiftsBoxLabel: 'Рабочие смены',
    vacationBoxLabel: 'Дни отпуска',
    sickBoxLabel: 'Больничные дни',
    trainingBoxLabel: 'Дни обучения',
    daysUnit: 'дн.',
    totalRowLabel: 'ИТОГО',
    page: 'Стр.',
    of: 'из',
    noData: 'Нет записей за выбранный период',
    hoursUnit: 'ч',
    isRtl: false,
    columns: [
      { key: 'date', title: 'Дата', width: 72, align: 'center' },
      { key: 'dayOfWeek', title: 'День', width: 52, align: 'center' },
      { key: 'firstIn', title: 'Вход', width: 46, align: 'center' },
      { key: 'lastOut', title: 'Выход', width: 46, align: 'center' },
      { key: 'grossHours', title: 'Брутто', width: 50, align: 'center' },
      { key: 'lunchDeducted', title: 'Обед', width: 50, align: 'center' },
      { key: 'netHours', title: 'Нетто', width: 52, align: 'center', bold: true },
      { key: 'nightHours', title: 'Ночные', width: 48, align: 'center' },
      { key: 'saturdayHours', title: 'Суббота', width: 48, align: 'center' },
      { key: 'overtimeHours', title: 'Овертайм', width: 44, align: 'center' },
      { key: 'overtime125Hours', title: '125%', width: 42, align: 'center' },
      { key: 'overtime150Hours', title: '150%', width: 42, align: 'center' },
      { key: 'notes', title: 'Заметки', width: 180, align: 'left' },
    ],
  },
  en: {
    systemTitle: 'TimeTracker SaaS',
    reportTitle: 'Timesheet & Attendance Report',
    companyLabel: 'Company:',
    employeeLabel: 'Employee:',
    periodLabel: 'Period:',
    generatedLabel: 'Generated:',
    shiftsLabel: 'Shifts:',
    summaryGross: 'Gross Total',
    summaryLunch: 'Lunch Deduct',
    summaryNet: 'Net Total',
    summaryNight: 'Night',
    summarySat: 'Saturday',
    summaryOvertime: 'Overtime',
    workedShiftsBoxLabel: 'Worked Shifts',
    vacationBoxLabel: 'Vacation Days',
    sickBoxLabel: 'Sick Days',
    trainingBoxLabel: 'Training Days',
    daysUnit: 'days',
    totalRowLabel: 'TOTAL',
    page: 'Page',
    of: 'of',
    noData: 'No records found for the selected period',
    hoursUnit: 'h',
    isRtl: false,
    columns: [
      { key: 'date', title: 'Date', width: 72, align: 'center' },
      { key: 'dayOfWeek', title: 'Day', width: 52, align: 'center' },
      { key: 'firstIn', title: 'In', width: 46, align: 'center' },
      { key: 'lastOut', title: 'Out', width: 46, align: 'center' },
      { key: 'grossHours', title: 'Gross', width: 50, align: 'center' },
      { key: 'lunchDeducted', title: 'Lunch', width: 50, align: 'center' },
      { key: 'netHours', title: 'Net', width: 52, align: 'center', bold: true },
      { key: 'nightHours', title: 'Night', width: 48, align: 'center' },
      { key: 'saturdayHours', title: 'Sat', width: 48, align: 'center' },
      { key: 'overtimeHours', title: 'OT', width: 44, align: 'center' },
      { key: 'overtime125Hours', title: '125%', width: 42, align: 'center' },
      { key: 'overtime150Hours', title: '150%', width: 42, align: 'center' },
      { key: 'notes', title: 'Notes', width: 180, align: 'left' },
    ],
  },
};

function truncateToWidth(
  text: string,
  maxWidth: number,
  font: PDFFont,
  fontSize: number
): string {
  if (!text) return '';
  const textWidth = font.widthOfTextAtSize(text, fontSize);
  if (textWidth <= maxWidth) return text;

  let current = text;
  while (current.length > 2) {
    current = current.slice(0, -1);
    const candidate = current + '…';
    if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
      return candidate;
    }
  }
  return current;
}

export async function generatePdfReport(
  rows: ReportRow[],
  clientName: string,
  periodTitle: string,
  _logoUrl?: string | null,
  lang: string = 'he',
  employeeName?: string | null
): Promise<Uint8Array> {
  const normLang = lang?.toLowerCase().startsWith('he')
    ? 'he'
    : lang?.toLowerCase().startsWith('ru')
    ? 'ru'
    : lang?.toLowerCase().startsWith('ar')
    ? 'he' // Use Hebrew RTL layout for Israel Arabic/Hebrew conventions
    : 'en';

  const t = LOCALES[normLang] || LOCALES['he']!;
  const isRtl = t.isRtl;

  const pdfDoc = await PDFDocument.create();
  pdfDoc.registerFontkit(fontkit);

  const font = await pdfDoc.embedFont(getArialRegularBytes(), { subset: true });
  const fontBold = await pdfDoc.embedFont(getArialBoldBytes(), { subset: true });

  // A4 Landscape format
  const pageWidth = 841.89;
  const pageHeight = 595.28;
  const startX = 35;
  const totalTableWidth = t.columns.reduce((sum, col) => sum + col.width, 0); // ~772

  // Summary statistics
  const totalGross = rows.reduce((acc, r) => acc + (r.grossHours || 0), 0);
  const totalLunch = rows.reduce((acc, r) => acc + (r.lunchDeducted || 0), 0);
  const totalNet = rows.reduce((acc, r) => acc + (r.netHours || 0), 0);
  const totalNight = rows.reduce((acc, r) => acc + (r.nightHours || 0), 0);
  const totalSat = rows.reduce((acc, r) => acc + (r.saturdayHours || 0), 0);
  const totalOt = rows.reduce((acc, r) => acc + (r.overtimeHours || 0), 0);
  const totalOt125 = rows.reduce((acc, r) => {
    const ot125 = r.overtime125Hours ?? Math.round(Math.min(2, r.overtimeHours || 0) * 100) / 100;
    return acc + ot125;
  }, 0);
  const totalOt150 = rows.reduce((acc, r) => {
    const ot125 = r.overtime125Hours ?? Math.round(Math.min(2, r.overtimeHours || 0) * 100) / 100;
    const ot150 = r.overtime150Hours ?? Math.max(0, Math.round(((r.overtimeHours || 0) - ot125) * 100) / 100);
    return acc + ot150;
  }, 0);

  // Shifts vs Leave / Training breakdown
  const shiftRows = rows.filter((r) => !r.entryType || r.entryType === 'shift');
  const vacationRows = rows.filter((r) => r.entryType === 'vacation');
  const sickRows = rows.filter((r) => r.entryType === 'sick');
  const trainingRows = rows.filter((r) => r.entryType === 'training');

  const shiftCount = shiftRows.length;
  const shiftNetHours = shiftRows.reduce((acc, r) => acc + (r.netHours || 0), 0);
  const vacationDays = vacationRows.length;
  const vacationHours = vacationRows.reduce((acc, r) => acc + (r.netHours || 0), 0);
  const sickDays = sickRows.length;
  const sickHours = sickRows.reduce((acc, r) => acc + (r.netHours || 0), 0);
  const trainingDays = trainingRows.length;
  const trainingHours = trainingRows.reduce((acc, r) => acc + (r.netHours || 0), 0);

  // Determine employee context
  const uniqueEmployees = Array.from(new Set(rows.map((r) => r.name))).filter(Boolean);
  const singleEmployeeName = employeeName || (uniqueEmployees.length === 1 ? uniqueEmployees[0] : null);

  // Compute calculated X coordinates for each column based on RTL / LTR
  interface RenderCol {
    def: ColumnDef;
    x: number;
    width: number;
  }

  const renderCols: RenderCol[] = [];
  if (isRtl) {
    let currentRight = startX + totalTableWidth;
    for (const col of t.columns) {
      const colX = currentRight - col.width;
      renderCols.push({ def: col, x: colX, width: col.width });
      currentRight -= col.width;
    }
  } else {
    let currentLeft = startX;
    for (const col of t.columns) {
      renderCols.push({ def: col, x: currentLeft, width: col.width });
      currentLeft += col.width;
    }
  }

  let page = pdfDoc.addPage([pageWidth, pageHeight]);
  let currentPageIndex = 1;
  const pages: PDFPage[] = [page];

  let y = pageHeight - 45;

  // 1. Header Banner
  page.drawRectangle({
    x: startX,
    y: y - 8,
    width: totalTableWidth,
    height: 48,
    color: rgb(0.06, 0.09, 0.16),
  });

  // Logo / System title on left
  page.drawText(t.systemTitle, {
    x: startX + 16,
    y: y + 16,
    size: 15,
    font: fontBold,
    color: rgb(0.13, 0.77, 0.37), // emerald
  });

  page.drawText(t.reportTitle, {
    x: startX + 16,
    y: y + 2,
    size: 9.5,
    font,
    color: rgb(0.7, 0.75, 0.85),
  });

  // Company, Period, and Employee info on right/center
  const rightEdge = startX + totalTableWidth - 16;
  const safeClientName = formatBidiText(clientName?.trim() || '');
  const safePeriodTitle = formatBidiText(periodTitle?.trim() || '');

  if (isRtl) {
    // In RTL:
    // 1. Right block: Company & Period
    const compLabelW = fontBold.widthOfTextAtSize(t.companyLabel, 10.5);
    const compValW = safeClientName ? fontBold.widthOfTextAtSize(safeClientName, 10.5) : 0;
    page.drawText(t.companyLabel, {
      x: rightEdge - compLabelW,
      y: y + 16,
      size: 10.5,
      font: fontBold,
      color: rgb(1, 1, 1),
    });
    if (safeClientName) {
      page.drawText(safeClientName, {
        x: rightEdge - compLabelW - 6 - compValW,
        y: y + 16,
        size: 10.5,
        font: fontBold,
        color: rgb(1, 1, 1),
      });
    }

    const periodLabelW = font.widthOfTextAtSize(t.periodLabel, 9);
    const periodValW = safePeriodTitle ? font.widthOfTextAtSize(safePeriodTitle, 9) : 0;
    page.drawText(t.periodLabel, {
      x: rightEdge - periodLabelW,
      y: y + 2,
      size: 9,
      font,
      color: rgb(0.75, 0.8, 0.9),
    });
    if (safePeriodTitle) {
      page.drawText(safePeriodTitle, {
        x: rightEdge - periodLabelW - 6 - periodValW,
        y: y + 2,
        size: 9,
        font,
        color: rgb(0.75, 0.8, 0.9),
      });
    }

    // 2. Middle-right block: Employee info (matching user red box)
    const col1Width = Math.max(compLabelW + compValW + 12, periodLabelW + periodValW + 12);
    const col2Right = rightEdge - col1Width - 32;

    if (singleEmployeeName) {
      const safeEmpName = formatBidiText(singleEmployeeName);
      const empLabelW = fontBold.widthOfTextAtSize(t.employeeLabel, 10.5);
      const empValW = fontBold.widthOfTextAtSize(safeEmpName, 10.5);
      page.drawText(t.employeeLabel, {
        x: col2Right - empLabelW,
        y: y + 16,
        size: 10.5,
        font: fontBold,
        color: rgb(1, 1, 1),
      });
      page.drawText(safeEmpName, {
        x: col2Right - empLabelW - 6 - empValW,
        y: y + 16,
        size: 10.5,
        font: fontBold,
        color: rgb(0.25, 0.9, 0.55), // emerald accent for the worker name
      });

      const shiftsText = formatBidiText(`${t.shiftsLabel} ${shiftCount}`);
      const shiftsW = font.widthOfTextAtSize(shiftsText, 9);
      page.drawText(shiftsText, {
        x: col2Right - shiftsW,
        y: y + 2,
        size: 9,
        font,
        color: rgb(0.75, 0.8, 0.9),
      });
    } else if (uniqueEmployees.length > 1) {
      const multiEmpText = formatBidiText(`${t.employeeLabel} ${uniqueEmployees.length}`);
      const multiEmpW = fontBold.widthOfTextAtSize(multiEmpText, 10.5);
      page.drawText(multiEmpText, {
        x: col2Right - multiEmpW,
        y: y + 16,
        size: 10.5,
        font: fontBold,
        color: rgb(1, 1, 1),
      });

      const shiftsText = formatBidiText(`${t.shiftsLabel} ${shiftCount}`);
      const shiftsW = font.widthOfTextAtSize(shiftsText, 9);
      page.drawText(shiftsText, {
        x: col2Right - shiftsW,
        y: y + 2,
        size: 9,
        font,
        color: rgb(0.75, 0.8, 0.9),
      });
    }
  } else {
    // In LTR:
    const compStr = formatBidiText(safeClientName ? `${t.companyLabel} ${safeClientName}` : t.companyLabel);
    const compW = fontBold.widthOfTextAtSize(compStr, 10.5);
    page.drawText(compStr, {
      x: rightEdge - compW,
      y: y + 16,
      size: 10.5,
      font: fontBold,
      color: rgb(1, 1, 1),
    });

    const periodStr = formatBidiText(safePeriodTitle ? `${t.periodLabel} ${safePeriodTitle}` : t.periodLabel);
    const periodW = font.widthOfTextAtSize(periodStr, 9);
    page.drawText(periodStr, {
      x: rightEdge - periodW,
      y: y + 2,
      size: 9,
      font,
      color: rgb(0.75, 0.8, 0.9),
    });

    const col1Width = Math.max(compW, periodW);
    const col2Right = rightEdge - col1Width - 32;

    if (singleEmployeeName) {
      const empStr = formatBidiText(`${t.employeeLabel} ${singleEmployeeName}`);
      const empW = fontBold.widthOfTextAtSize(empStr, 10.5);
      page.drawText(empStr, {
        x: col2Right - empW,
        y: y + 16,
        size: 10.5,
        font: fontBold,
        color: rgb(0.25, 0.9, 0.55),
      });

      const shiftsText = formatBidiText(`${t.shiftsLabel} ${shiftCount}`);
      const shiftsW = font.widthOfTextAtSize(shiftsText, 9);
      page.drawText(shiftsText, {
        x: col2Right - shiftsW,
        y: y + 2,
        size: 9,
        font,
        color: rgb(0.75, 0.8, 0.9),
      });
    } else if (uniqueEmployees.length > 1) {
      const empsStr = formatBidiText(`${t.employeeLabel} ${uniqueEmployees.length}`);
      const empsW = fontBold.widthOfTextAtSize(empsStr, 10.5);
      page.drawText(empsStr, {
        x: col2Right - empsW,
        y: y + 16,
        size: 10.5,
        font: fontBold,
        color: rgb(1, 1, 1),
      });

      const shiftsText = formatBidiText(`${t.shiftsLabel} ${shiftCount}`);
      const shiftsW = font.widthOfTextAtSize(shiftsText, 9);
      page.drawText(shiftsText, {
        x: col2Right - shiftsW,
        y: y + 2,
        size: 9,
        font,
        color: rgb(0.75, 0.8, 0.9),
      });
    }
  }

  y -= 48;

  // 2. Summary KPI Metric Boxes (6 key metrics including Gross, Lunch, Net)
  const summaryBoxes = [
    {
      label: t.summaryGross,
      value: totalGross.toFixed(1),
      bg: rgb(0.95, 0.96, 0.98),
      textCol: rgb(0.2, 0.25, 0.35),
    },
    {
      label: t.summaryLunch,
      value: `-${totalLunch.toFixed(1)}`,
      bg: rgb(0.99, 0.95, 0.95),
      textCol: rgb(0.85, 0.25, 0.25),
    },
    {
      label: t.summaryNet,
      value: totalNet.toFixed(1),
      bg: rgb(0.93, 0.98, 0.95),
      textCol: rgb(0.06, 0.55, 0.28),
      isKey: true,
    },
    {
      label: t.summaryNight,
      value: totalNight.toFixed(1),
      bg: rgb(0.95, 0.96, 0.98),
      textCol: rgb(0.3, 0.35, 0.45),
    },
    {
      label: t.summarySat,
      value: totalSat.toFixed(1),
      bg: rgb(0.95, 0.96, 0.98),
      textCol: rgb(0.3, 0.35, 0.45),
    },
    {
      label: t.summaryOvertime,
      value: totalOt.toFixed(1),
      bg: rgb(0.99, 0.97, 0.93),
      textCol: rgb(0.8, 0.5, 0.1),
    },
  ];

  const boxGap = 8;
  const boxWidth = (totalTableWidth - (summaryBoxes.length - 1) * boxGap) / summaryBoxes.length;
  const boxHeight = 32;

  for (let bi = 0; bi < summaryBoxes.length; bi++) {
    const box = summaryBoxes[bi]!;
    const bx = isRtl
      ? startX + totalTableWidth - (bi + 1) * boxWidth - bi * boxGap
      : startX + bi * (boxWidth + boxGap);

    // Box background
    page.drawRectangle({
      x: bx,
      y: y - boxHeight + 8,
      width: boxWidth,
      height: boxHeight,
      color: box.bg,
      borderColor: box.isKey ? rgb(0.2, 0.7, 0.4) : rgb(0.88, 0.9, 0.94),
      borderWidth: box.isKey ? 1.2 : 0.6,
    });

    const lblW = font.widthOfTextAtSize(box.label, 7.5);
    const valW = fontBold.widthOfTextAtSize(box.value, 10.5);

    page.drawText(box.label, {
      x: bx + (boxWidth - lblW) / 2,
      y: y + 10,
      size: 7.5,
      font,
      color: rgb(0.45, 0.5, 0.6),
    });

    page.drawText(box.value, {
      x: bx + (boxWidth - valW) / 2,
      y: y - 2,
      size: 10.5,
      font: fontBold,
      color: box.textCol,
    });
  }

  y -= boxHeight + 8;

  // 2.1 Leave / Training & Worked Shifts Monthly Breakdown Cards (Vacation, Sick, Training)
  const formatLeaveCardVal = (days: number, hrs: number) =>
    isRtl
      ? `${t.daysUnit}: ${days} (${hrs.toFixed(1)} ${t.hoursUnit})`
      : `${days} ${t.daysUnit} (${hrs.toFixed(1)} ${t.hoursUnit})`;
  const formatShiftsCardVal = (cnt: number, hrs: number) =>
    isRtl
      ? `${t.shiftsLabel} ${cnt} (${hrs.toFixed(1)} ${t.hoursUnit})`
      : `${cnt} (${hrs.toFixed(1)} ${t.hoursUnit})`;

  const leaveBoxes = [
    {
      label: t.workedShiftsBoxLabel,
      value: formatShiftsCardVal(shiftCount, shiftNetHours),
      bg: rgb(0.95, 0.97, 0.96),
      border: rgb(0.75, 0.86, 0.8),
      textCol: rgb(0.12, 0.42, 0.25),
      active: shiftCount > 0,
    },
    {
      label: t.vacationBoxLabel,
      value: formatLeaveCardVal(vacationDays, vacationHours),
      bg: vacationDays > 0 ? rgb(0.93, 0.97, 1.0) : rgb(0.97, 0.98, 0.99),
      border: vacationDays > 0 ? rgb(0.55, 0.78, 0.96) : rgb(0.88, 0.9, 0.94),
      textCol: vacationDays > 0 ? rgb(0.08, 0.42, 0.75) : rgb(0.5, 0.55, 0.65),
      active: vacationDays > 0,
    },
    {
      label: t.sickBoxLabel,
      value: formatLeaveCardVal(sickDays, sickHours),
      bg: sickDays > 0 ? rgb(1.0, 0.94, 0.95) : rgb(0.97, 0.98, 0.99),
      border: sickDays > 0 ? rgb(0.94, 0.65, 0.7) : rgb(0.88, 0.9, 0.94),
      textCol: sickDays > 0 ? rgb(0.75, 0.18, 0.28) : rgb(0.5, 0.55, 0.65),
      active: sickDays > 0,
    },
    {
      label: t.trainingBoxLabel,
      value: formatLeaveCardVal(trainingDays, trainingHours),
      bg: trainingDays > 0 ? rgb(0.95, 0.94, 1.0) : rgb(0.97, 0.98, 0.99),
      border: trainingDays > 0 ? rgb(0.72, 0.68, 0.95) : rgb(0.88, 0.9, 0.94),
      textCol: trainingDays > 0 ? rgb(0.35, 0.24, 0.75) : rgb(0.5, 0.55, 0.65),
      active: trainingDays > 0,
    },
  ];

  const leaveBoxGap = 8;
  const leaveBoxWidth =
    (totalTableWidth - (leaveBoxes.length - 1) * leaveBoxGap) / leaveBoxes.length;
  const leaveBoxHeight = 25;

  for (let li = 0; li < leaveBoxes.length; li++) {
    const lBox = leaveBoxes[li]!;
    const lx = isRtl
      ? startX + totalTableWidth - (li + 1) * leaveBoxWidth - li * leaveBoxGap
      : startX + li * (leaveBoxWidth + leaveBoxGap);

    page.drawRectangle({
      x: lx,
      y: y - leaveBoxHeight + 8,
      width: leaveBoxWidth,
      height: leaveBoxHeight,
      color: lBox.bg,
      borderColor: lBox.border,
      borderWidth: lBox.active ? 0.9 : 0.5,
    });

    const safeLabel = formatBidiText(lBox.label);
    const safeVal = formatBidiText(lBox.value);
    const lblW = font.widthOfTextAtSize(safeLabel, 7);
    const valW = fontBold.widthOfTextAtSize(safeVal, 8.5);

    page.drawText(safeLabel, {
      x: lx + (leaveBoxWidth - lblW) / 2,
      y: y + 10,
      size: 7,
      font,
      color: rgb(0.42, 0.47, 0.57),
    });

    page.drawText(safeVal, {
      x: lx + (leaveBoxWidth - valW) / 2,
      y: y - 0.5,
      size: 8.5,
      font: fontBold,
      color: lBox.textCol,
    });
  }

  y -= leaveBoxHeight + 12;

  // Helper to draw Table Header Row
  const drawTableHeader = (targetPage: PDFPage, currentY: number) => {
    targetPage.drawRectangle({
      x: startX,
      y: currentY - 5,
      width: totalTableWidth,
      height: 20,
      color: rgb(0.12, 0.16, 0.24), // dark sleek header
    });

    for (const rCol of renderCols) {
      const titleStr = rCol.def.title;
      const titleW = fontBold.widthOfTextAtSize(titleStr, 8);
      let textX: number;
      if (rCol.def.align === 'center') {
        textX = rCol.x + (rCol.width - titleW) / 2;
      } else if (rCol.def.align === 'right' || isRtl) {
        textX = rCol.x + rCol.width - 6 - titleW;
      } else {
        textX = rCol.x + 6;
      }

      targetPage.drawText(titleStr, {
        x: textX,
        y: currentY + 1,
        size: 8,
        font: fontBold,
        color: rgb(0.95, 0.97, 1.0),
      });
    }
  };

  // Draw first table header
  drawTableHeader(page, y);
  y -= 18;

  // If no rows
  if (rows.length === 0) {
    const noDataStr = t.noData;
    const ndW = font.widthOfTextAtSize(noDataStr, 10);
    page.drawText(noDataStr, {
      x: startX + (totalTableWidth - ndW) / 2,
      y: y - 25,
      size: 10,
      font,
      color: rgb(0.5, 0.55, 0.65),
    });
  }

  const rowHeight = 16.5;

  // 3. Render Table Rows (grouped by employee if multiple employees)
  const displayRows = [...rows];
  if (uniqueEmployees.length > 1) {
    displayRows.sort((a, b) => (a.name || '').localeCompare(b.name || '') || a.date.localeCompare(b.date));
  }

  let lastEmployeeName: string | null = null;

  for (let i = 0; i < displayRows.length; i++) {
    const r = displayRows[i]!;

    // Multi-employee section divider
    if (uniqueEmployees.length > 1 && r.name !== lastEmployeeName) {
      lastEmployeeName = r.name;
      if (y < 46) {
        page = pdfDoc.addPage([pageWidth, pageHeight]);
        currentPageIndex++;
        pages.push(page);
        y = pageHeight - 45;
        drawTableHeader(page, y);
        y -= 18;
      }

      page.drawRectangle({
        x: startX,
        y: y - 4,
        width: totalTableWidth,
        height: 17,
        color: rgb(0.12, 0.16, 0.24),
      });

      const secTitle = formatBidiText(`${t.employeeLabel} ${r.name} (${r.empId})`);
      const secW = fontBold.widthOfTextAtSize(secTitle, 8.5);
      const secX = isRtl ? startX + totalTableWidth - 10 - secW : startX + 10;
      page.drawText(secTitle, {
        x: secX,
        y: y + 1,
        size: 8.5,
        font: fontBold,
        color: rgb(0.25, 0.9, 0.55),
      });

      y -= 17;
    }

    // Pagination check: bottom margin is 35pt
    if (y < 42) {
      page = pdfDoc.addPage([pageWidth, pageHeight]);
      currentPageIndex++;
      pages.push(page);
      y = pageHeight - 45;
      drawTableHeader(page, y);
      y -= 18;
    }

    const isEven = i % 2 === 0;

    // Row background (alternating zebra stripes, with soft accents for repeat call-outs and leave days)
    const rowBg = r.entryType === 'vacation'
      ? rgb(0.93, 0.97, 1.0)
      : r.entryType === 'sick'
        ? rgb(1.0, 0.94, 0.95)
        : r.entryType === 'training'
          ? rgb(0.95, 0.94, 1.0)
          : r.isCallout
            ? rgb(1.0, 0.98, 0.93)
            : isEven
              ? rgb(0.98, 0.99, 1.0)
              : rgb(1, 1, 1);
    const rowBorder = r.entryType === 'vacation'
      ? rgb(0.65, 0.82, 0.96)
      : r.entryType === 'sick'
        ? rgb(0.95, 0.72, 0.76)
        : r.entryType === 'training'
          ? rgb(0.76, 0.73, 0.96)
          : r.isCallout
            ? rgb(0.95, 0.78, 0.45)
            : rgb(0.9, 0.92, 0.95);
    const hasAccentBorder = Boolean(r.isCallout || (r.entryType && r.entryType !== 'shift'));

    page.drawRectangle({
      x: startX,
      y: y - 4,
      width: totalTableWidth,
      height: rowHeight,
      color: rowBg,
      borderColor: rowBorder,
      borderWidth: hasAccentBorder ? 0.6 : 0.4,
    });

    // Draw row cells
    for (const rCol of renderCols) {
      let rawVal = '';
      let isBold = false;
      let cellColor = rgb(0.15, 0.18, 0.25);

      switch (rCol.def.key) {
        case 'date':
          rawVal = (formatIsoToDisplayDate(r.date) || r.date) + (r.isManual ? ' *' : '');
          break;
        case 'dayOfWeek':
          rawVal = getDayOfWeek(r.date, normLang) || r.dayOfWeek || '';
          break;
        case 'name':
          rawVal = r.name;
          break;
        case 'firstIn':
          rawVal = r.firstIn || '—';
          break;
        case 'lastOut':
          rawVal = r.lastOut || '—';
          break;
        case 'grossHours':
          rawVal = r.grossHours > 0 ? r.grossHours.toFixed(2) : '0.00';
          break;
        case 'lunchDeducted':
          rawVal = r.lunchDeducted > 0 ? r.lunchDeducted.toFixed(2) : '0.00';
          if (r.lunchDeducted > 0) cellColor = rgb(0.7, 0.2, 0.2); // subtle reddish for lunch deduction
          break;
        case 'netHours':
          rawVal = r.netHours > 0 ? r.netHours.toFixed(2) : '0.00';
          isBold = true;
          cellColor = rgb(0.06, 0.55, 0.28); // emerald bold for Net
          break;
        case 'nightHours':
          rawVal = r.nightHours > 0 ? r.nightHours.toFixed(2) : '0.00';
          if (r.nightHours > 0) cellColor = rgb(0.2, 0.35, 0.65);
          break;
        case 'saturdayHours':
          rawVal = r.saturdayHours > 0 ? r.saturdayHours.toFixed(2) : '0.00';
          if (r.saturdayHours > 0) cellColor = rgb(0.55, 0.2, 0.65);
          break;
        case 'overtimeHours':
          rawVal = r.overtimeHours > 0 ? r.overtimeHours.toFixed(2) : '0.00';
          if (r.overtimeHours > 0) cellColor = rgb(0.75, 0.45, 0.05);
          break;
        case 'overtime125Hours': {
          const ot125 = r.overtime125Hours ?? Math.round(Math.min(2, r.overtimeHours || 0) * 100) / 100;
          rawVal = ot125 > 0 ? ot125.toFixed(2) : '0.00';
          if (ot125 > 0) cellColor = rgb(0.75, 0.45, 0.05);
          break;
        }
        case 'overtime150Hours': {
          const ot125 = r.overtime125Hours ?? Math.round(Math.min(2, r.overtimeHours || 0) * 100) / 100;
          const ot150 = r.overtime150Hours ?? Math.max(0, Math.round(((r.overtimeHours || 0) - ot125) * 100) / 100);
          rawVal = ot150 > 0 ? ot150.toFixed(2) : '0.00';
          if (ot150 > 0) cellColor = rgb(0.75, 0.25, 0.15);
          break;
        }
        case 'notes':
          rawVal = localizeSystemNote(r.notes || '', normLang);
          cellColor = rgb(0.35, 0.4, 0.48);
          break;
        default:
          rawVal = '';
      }

      const activeFont = isBold ? fontBold : font;
      const fontSize = 7.5;
      const maxW = rCol.width - 8;
      const truncated = truncateToWidth(rawVal, maxW, activeFont, fontSize);
      const cellText = formatBidiText(truncated);

      if (cellText && cellText.trim() !== '') {
        const textW = activeFont.widthOfTextAtSize(cellText, fontSize);

        let textX: number;
        if (rCol.def.align === 'center') {
          textX = rCol.x + (rCol.width - textW) / 2;
        } else if (rCol.def.align === 'right' || isRtl) {
          textX = rCol.x + rCol.width - 5 - textW;
        } else {
          textX = rCol.x + 5;
        }

        page.drawText(cellText, {
          x: textX,
          y: y + 1.5,
          size: fontSize,
          font: activeFont,
          color: cellColor,
        });
      }
    }

    y -= rowHeight;
  }

  // 3.1 Final Monthly Totals Row at bottom of table
  if (displayRows.length > 0) {
    if (y < 44) {
      page = pdfDoc.addPage([pageWidth, pageHeight]);
      currentPageIndex++;
      pages.push(page);
      y = pageHeight - 45;
      drawTableHeader(page, y);
      y -= 18;
    }

    const totalRowHeight = 18;
    page.drawRectangle({
      x: startX,
      y: y - 5,
      width: totalTableWidth,
      height: totalRowHeight,
      color: rgb(0.92, 0.95, 0.97),
      borderColor: rgb(0.72, 0.78, 0.86),
      borderWidth: 0.8,
    });

    const summaryNoteParts: string[] = [];
    if (vacationDays > 0) {
      summaryNoteParts.push(
        isRtl
          ? `${t.vacationBoxLabel}: ${vacationDays} (${vacationHours.toFixed(1)})`
          : `${t.vacationBoxLabel}: ${vacationDays} (${vacationHours.toFixed(1)} ${t.hoursUnit})`
      );
    }
    if (sickDays > 0) {
      summaryNoteParts.push(
        isRtl
          ? `${t.sickBoxLabel}: ${sickDays} (${sickHours.toFixed(1)})`
          : `${t.sickBoxLabel}: ${sickDays} (${sickHours.toFixed(1)} ${t.hoursUnit})`
      );
    }
    if (trainingDays > 0) {
      summaryNoteParts.push(
        isRtl
          ? `${t.trainingBoxLabel}: ${trainingDays} (${trainingHours.toFixed(1)})`
          : `${t.trainingBoxLabel}: ${trainingDays} (${trainingHours.toFixed(1)} ${t.hoursUnit})`
      );
    }
    const bottomNotesSummary = summaryNoteParts.join(' • ');

    for (const rCol of renderCols) {
      let rawVal = '';
      let cellColor = rgb(0.1, 0.14, 0.22);

      switch (rCol.def.key) {
        case 'date':
          rawVal = t.totalRowLabel;
          break;
        case 'dayOfWeek':
          rawVal = `${shiftCount}`;
          break;
        case 'grossHours':
          rawVal = totalGross.toFixed(2);
          break;
        case 'lunchDeducted':
          rawVal = totalLunch.toFixed(2);
          if (totalLunch > 0) cellColor = rgb(0.7, 0.2, 0.2);
          break;
        case 'netHours':
          rawVal = totalNet.toFixed(2);
          cellColor = rgb(0.06, 0.5, 0.25);
          break;
        case 'nightHours':
          rawVal = totalNight.toFixed(2);
          break;
        case 'saturdayHours':
          rawVal = totalSat.toFixed(2);
          break;
        case 'overtimeHours':
          rawVal = totalOt.toFixed(2);
          break;
        case 'overtime125Hours':
          rawVal = totalOt125.toFixed(2);
          break;
        case 'overtime150Hours':
          rawVal = totalOt150.toFixed(2);
          break;
        case 'notes':
          rawVal = bottomNotesSummary;
          cellColor = rgb(0.25, 0.3, 0.42);
          break;
        default:
          rawVal = '';
      }

      if (!rawVal) continue;
      const fontSize = 7.5;
      const maxW = rCol.width - 8;
      const truncated = truncateToWidth(rawVal, maxW, fontBold, fontSize);
      const cellText = formatBidiText(truncated);
      if (!cellText.trim()) continue;

      const textW = fontBold.widthOfTextAtSize(cellText, fontSize);
      let textX: number;
      if (rCol.def.align === 'center') {
        textX = rCol.x + (rCol.width - textW) / 2;
      } else if (rCol.def.align === 'right' || isRtl) {
        textX = rCol.x + rCol.width - 5 - textW;
      } else {
        textX = rCol.x + 5;
      }

      page.drawText(cellText, {
        x: textX,
        y: y + 0.5,
        size: fontSize,
        font: fontBold,
        color: cellColor,
      });
    }

    y -= totalRowHeight;
  }

  // 4. Page Footers (Page X of Y)
  const totalPages = pages.length;
  for (let pIdx = 0; pIdx < totalPages; pIdx++) {
    const curP = pages[pIdx]!;
    const footerText = formatBidiText(`${t.page} ${pIdx + 1} ${t.of} ${totalPages}`);
    const fW = font.widthOfTextAtSize(footerText, 7.5);

    curP.drawText(footerText, {
      x: startX + (totalTableWidth - fW) / 2,
      y: 18,
      size: 7.5,
      font,
      color: rgb(0.55, 0.6, 0.7),
    });

    const sysW = font.widthOfTextAtSize(t.systemTitle, 7.5);
    curP.drawText(t.systemTitle, {
      x: isRtl ? startX + 16 : startX + totalTableWidth - sysW - 16,
      y: 18,
      size: 7.5,
      font,
      color: rgb(0.65, 0.7, 0.78),
    });
  }

  return await pdfDoc.save();
}
