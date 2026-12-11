import ExcelJS from 'exceljs';

import { toMinskDate } from '@/modules/trips/booking';

import type { HistoryRow, MileageRow } from './queries';

/**
 * Выгрузка журнала выездов: один файл, в нём по листу на каждую машину или
 * каждого водителя — по образцу бумажного журнала, который ведётся в каждой
 * машине (`журнал выездов для бота.xlsx`). Первый лист — итог по всем.
 *
 * Колонка, по которой разложено, уходит в шапку листа, как в бумажном журнале:
 * в журнале машины нет колонки «Автомобиль», в журнале водителя — «Водитель».
 *
 * Отдельно от route handler, чтобы ровно этот же код можно было прогнать на
 * тестовых данных скриптом, без вкладки Teams и без базы.
 */

export type JournalGroupBy = 'car' | 'driver';

export interface JournalOptions {
  since: string;
  until: string;
  groupBy: JournalGroupBy;
}

const MONTHS = [
  'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря',
];

function toDisplayDate(isoDate: string): string {
  const [year, month, day] = isoDate.split('-');
  return `${day}.${month}.${year}`;
}

/** «с 1 по 30 ноября 2026 г.», через месяцы и годы — полностью. */
function periodTitle(since: string, until: string): string {
  const [sy, sm, sd] = since.split('-').map(Number);
  const [uy, um, ud] = until.split('-').map(Number);
  const end = `${ud} ${MONTHS[um - 1]} ${uy} г.`;

  if (sy !== uy) return `с ${sd} ${MONTHS[sm - 1]} ${sy} г. по ${end}`;
  if (sm !== um) return `с ${sd} ${MONTHS[sm - 1]} по ${end}`;
  return `с ${sd} по ${end}`;
}

interface Column {
  header: string;
  width: number;
  value: (row: HistoryRow) => string | number;
  /** Та же колонка для строки пробега без поездки. */
  mileage: (row: MileageRow) => string | number;
  align: 'left' | 'center';
}

function mileageKm(row: MileageRow): number {
  return row.fromKm === null ? 0 : row.toKm - row.fromKm;
}

/**
 * Если ехали без водителя, за рулём был кто-то из едущих. Автор, который
 * оформил поездку для других, за рулём не был.
 */
function whoDrove(row: HistoryRow): string {
  if (row.driverName) return row.driverName;
  return row.authorTravels ? `${row.authorName} (сам)` : `${row.travelerNames.join(', ')} (сами)`;
}

/** Кто ехал; если автор только оформил поездку — он отдельной припиской. */
function whoTravelled(row: HistoryRow): string {
  return row.authorTravels
    ? row.authorName
    : `${row.travelerNames.join(', ')} (оформил: ${row.authorName})`;
}

const COLUMNS = {
  date: {
    header: 'Дата',
    width: 11,
    value: (row) => toDisplayDate(toMinskDate(new Date(row.startsAt))),
    mileage: (row) => toDisplayDate(toMinskDate(new Date(row.at))),
    align: 'center',
  },
  car: {
    header: 'Автомобиль',
    width: 24,
    value: (row) => row.carLabel ?? '—',
    mileage: (row) => row.carLabel,
    align: 'left',
  },
  driver: { header: 'Водитель', width: 24, value: whoDrove, mileage: () => '—', align: 'left' },
  author: {
    header: 'Сотрудник',
    width: 22,
    value: whoTravelled,
    mileage: (row) => `АХО: ${row.enteredBy}`,
    align: 'left',
  },
  route: {
    header: 'Город следования',
    width: 22,
    value: (row) => row.route,
    mileage: (row) => (row.afterRepair ? 'в ремонт и обратно' : 'без поездки'),
    align: 'left',
  },
  start: {
    header: 'Пробег машины при выезде',
    width: 15,
    value: (row) => row.odometerStartKm ?? '',
    mileage: (row) => row.fromKm ?? '',
    align: 'center',
  },
  end: {
    header: 'Пробег машины при возврате',
    width: 15,
    value: (row) => row.odometerEndKm ?? '',
    mileage: (row) => row.toKm,
    align: 'center',
  },
  fuel: {
    header: 'Заправка, ЛИТРЫ',
    width: 11,
    value: (row) => row.fuelLiters ?? '',
    mileage: () => '',
    align: 'center',
  },
  place: {
    header: 'Место заправки',
    width: 20,
    value: (row) => row.fuelPlace ?? '',
    mileage: () => '',
    align: 'left',
  },
  note: {
    header: 'Примечание',
    width: 30,
    value: (row) => row.returnNote ?? '',
    mileage: (row) => [`+${mileageKm(row).toLocaleString('ru-RU')} км`, row.note].filter(Boolean).join(', '),
    align: 'left',
  },
} satisfies Record<string, Column>;

const THIN: Partial<ExcelJS.Borders> = {
  top: { style: 'thin' },
  left: { style: 'thin' },
  bottom: { style: 'thin' },
  right: { style: 'thin' },
};

const PAGE_SETUP: Partial<ExcelJS.PageSetup> = {
  orientation: 'landscape',
  paperSize: 9,
  fitToPage: true,
  fitToWidth: 1,
  fitToHeight: 0,
};

const HEADER_ROW = 6;

interface Group {
  /** Подпись в шапке листа и в итоге. */
  label: string;
  /** Подпись строки 3: «Автомобиль, государственный номер:» или «Водитель:». */
  subject: string;
  /** Колонка, которая на этом листе не нужна — она в шапке. */
  omit: 'car' | 'driver' | null;
  rows: HistoryRow[];
  /** Пробег без поездки — только в журнале машины. */
  mileage: MileageRow[];
}

function groupRows(rows: HistoryRow[], groupBy: JournalGroupBy, mileage: MileageRow[]): Group[] {
  const groups = new Map<string, Group>();

  for (const row of rows) {
    const key = groupBy === 'car' ? row.carId : row.driverId;
    const id = key ?? 'none';

    if (!groups.has(id)) {
      groups.set(id, groupBy === 'car'
        ? key
          ? { label: row.carLabel ?? '—', subject: 'Автомобиль, государственный номер:', omit: 'car', rows: [], mileage: [] }
          : { label: 'Машина не выбрана', subject: 'Машина не выбрана', omit: null, rows: [], mileage: [] }
        : key
          ? { label: row.driverName ?? '—', subject: 'Водитель:', omit: 'driver', rows: [], mileage: [] }
          // Поездки, где за рулём был сам сотрудник, — отдельным листом,
          // чтобы в выгрузке по водителям не пропал ни один выезд.
          : { label: 'Без водителя', subject: 'Ехали сами, без водителя', omit: null, rows: [], mileage: [] });
    }
    groups.get(id)?.rows.push(row);
  }

  // Водителя у пробега без поездки нет: в выгрузку по водителям он не идёт.
  if (groupBy === 'car') {
    for (const row of mileage) {
      if (!groups.has(row.carId)) {
        groups.set(row.carId, {
          label: row.carLabel,
          subject: 'Автомобиль, государственный номер:',
          omit: 'car',
          rows: [],
          mileage: [],
        });
      }
      groups.get(row.carId)?.mileage.push(row);
    }
  }

  return [...groups.entries()]
    .sort(([a, x], [b, y]) => (a === 'none' ? 1 : b === 'none' ? -1 : x.label.localeCompare(y.label, 'ru')))
    .map(([, group]) => group);
}

/** Имя листа Excel: до 31 знака, без []:*?/\ и без повторов. */
function sheetName(label: string, taken: Set<string>): string {
  const base = label.replace(/[[\]:*?/\\]/g, ' ').trim().slice(0, 31) || 'Лист';
  let name = base;
  for (let n = 2; taken.has(name.toLowerCase()); n += 1) {
    const suffix = ` (${n})`;
    name = base.slice(0, 31 - suffix.length) + suffix;
  }
  taken.add(name.toLowerCase());
  return name;
}

function totals(rows: HistoryRow[], mileage: MileageRow[] = []): { km: number; fuel: number; extraKm: number } {
  const extraKm = mileage.reduce((sum, row) => sum + mileageKm(row), 0);
  return {
    km: rows.reduce((sum, row) => sum + (row.distanceKm ?? 0), 0) + extraKm,
    fuel: Math.round(rows.reduce((sum, row) => sum + (row.fuelLiters ?? 0), 0) * 10) / 10,
    extraKm,
  };
}

function writeTitle(sheet: ExcelJS.Worksheet, title: string, period: string, last: number): void {
  sheet.mergeCells(1, 1, 1, last);
  sheet.getCell(1, 1).value = title;
  sheet.getCell(1, 1).font = { bold: true, size: 16 };
  sheet.getCell(1, 1).alignment = { horizontal: 'center' };
  sheet.getRow(1).height = 24;

  sheet.mergeCells(2, 1, 2, last);
  sheet.getCell(2, 1).value = period;
  sheet.getCell(2, 1).font = { bold: true, size: 14 };
  sheet.getCell(2, 1).alignment = { horizontal: 'center' };
  sheet.getRow(2).height = 21;
}

function writeTable(
  sheet: ExcelJS.Worksheet,
  headerRow: number,
  headers: string[],
  values: (string | number)[][],
  align: ('left' | 'center')[],
): void {
  const header = sheet.getRow(headerRow);
  headers.forEach((text, index) => {
    const cell = header.getCell(index + 1);
    cell.value = text;
    cell.font = { bold: true };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.border = THIN;
  });
  header.height = 45;

  values.forEach((line, offset) => {
    const row = sheet.getRow(headerRow + 1 + offset);
    line.forEach((value, index) => {
      const cell = row.getCell(index + 1);
      cell.value = value;
      cell.alignment = { horizontal: align[index], vertical: 'top', wrapText: true };
      cell.border = THIN;
    });
  });
}

function writeJournalSheet(workbook: ExcelJS.Workbook, name: string, group: Group, period: string): void {
  const columns: Column[] = [
    COLUMNS.date,
    ...(group.omit === 'car' ? [] : [COLUMNS.car]),
    ...(group.omit === 'driver' ? [] : [COLUMNS.driver]),
    COLUMNS.author,
    COLUMNS.route,
    COLUMNS.start,
    COLUMNS.end,
    COLUMNS.fuel,
    COLUMNS.place,
    COLUMNS.note,
  ];
  const last = columns.length;

  const sheet = workbook.addWorksheet(name, {
    pageSetup: { ...PAGE_SETUP, printTitlesRow: `${HEADER_ROW}:${HEADER_ROW}` },
  });
  sheet.columns = columns.map((column) => ({ width: column.width }));

  writeTitle(sheet, group.omit === 'driver' ? 'ЖУРНАЛ ВЫЕЗДОВ ВОДИТЕЛЯ' : 'ЖУРНАЛ ВЫЕЗДОВ', period, last);

  // Строка 3: подпись слева жирным, значение — жирным курсивом, как в образце.
  if (group.omit) {
    sheet.mergeCells(3, 1, 3, 3);
    sheet.getCell(3, 1).value = group.subject;
    sheet.getCell(3, 1).font = { bold: true };
    sheet.mergeCells(3, 4, 3, Math.min(last, 6));
    sheet.getCell(3, 4).value = group.label;
    sheet.getCell(3, 4).font = { bold: true, italic: true };
    sheet.getCell(3, 4).alignment = { horizontal: 'center' };
  } else {
    sheet.mergeCells(3, 1, 3, last);
    sheet.getCell(3, 1).value = group.subject;
    sheet.getCell(3, 1).font = { bold: true };
  }

  // Поездки и пробег без поездки — одной лентой по времени, как в бумажном
  // журнале: иначе одометр в соседних строках скачет.
  const lines = [
    ...group.rows.map((row) => ({ at: row.startsAt, cells: columns.map((column) => column.value(row)) })),
    ...group.mileage.map((row) => ({ at: row.at, cells: columns.map((column) => column.mileage(row)) })),
  ].sort((a, b) => a.at.localeCompare(b.at));

  writeTable(
    sheet,
    HEADER_ROW,
    columns.map((column) => column.header),
    lines.map((line) => line.cells),
    columns.map((column) => column.align),
  );

  const { km, fuel, extraKm } = totals(group.rows, group.mileage);
  const totalRow = HEADER_ROW + lines.length + 2;
  sheet.mergeCells(totalRow, 1, totalRow, last);
  sheet.getCell(totalRow, 1).value =
    `Итого: выездов ${group.rows.length}, пробег ${km.toLocaleString('ru-RU')} км` +
    (extraKm > 0 ? ` (из них без поездки ${extraKm.toLocaleString('ru-RU')} км)` : '') +
    `, заправлено ${fuel.toLocaleString('ru-RU')} л`;
  sheet.getCell(totalRow, 1).font = { bold: true };
}

/**
 * Первый лист — итог: сколько выездов, километров и литров у каждой машины или
 * водителя. Для сверки топлива его хватает, листы ниже — для подробностей.
 */
function writeSummarySheet(workbook: ExcelJS.Workbook, groups: Group[], period: string, groupBy: JournalGroupBy): void {
  const sheet = workbook.addWorksheet('Итого', { pageSetup: PAGE_SETUP });
  sheet.columns = [{ width: 34 }, { width: 12 }, { width: 14 }, { width: 16 }];

  writeTitle(sheet, groupBy === 'car' ? 'ИТОГ ПО МАШИНАМ' : 'ИТОГ ПО ВОДИТЕЛЯМ', period, 4);

  if (groups.length === 0) {
    sheet.mergeCells(4, 1, 4, 4);
    sheet.getCell(4, 1).value = 'За период выездов нет.';
    return;
  }

  const lines = groups.map((group) => {
    const { km, fuel } = totals(group.rows, group.mileage);
    return [group.label, group.rows.length, km, fuel];
  });
  const all = totals(
    groups.flatMap((group) => group.rows),
    groups.flatMap((group) => group.mileage),
  );
  lines.push(['Всего', groups.reduce((sum, group) => sum + group.rows.length, 0), all.km, all.fuel]);

  writeTable(
    sheet,
    4,
    [groupBy === 'car' ? 'Автомобиль' : 'Водитель', 'Выездов', 'Пробег, км', 'Заправлено, литры'],
    lines,
    ['left', 'center', 'center', 'center'],
  );
  sheet.getRow(4 + lines.length).font = { bold: true };
}

export function buildJournalWorkbook(
  rows: HistoryRow[],
  options: JournalOptions,
  mileage: MileageRow[] = [],
): ExcelJS.Workbook {
  // Отменённые поездки не выезжали — в журнал выездов они не попадают.
  // Журнал заполняется по порядку дней, а история на экране — от новых к старым.
  const closed = rows
    .filter((row) => row.status === 'closed')
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt));

  const groups = groupRows(closed, options.groupBy, mileage);
  const period = periodTitle(options.since, options.until);

  const workbook = new ExcelJS.Workbook();
  writeSummarySheet(workbook, groups, period, options.groupBy);

  const taken = new Set(['итого']);
  for (const group of groups) {
    writeJournalSheet(workbook, sheetName(group.label, taken), group, period);
  }

  return workbook;
}
