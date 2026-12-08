import ExcelJS from 'exceljs';

import { toMinskDate } from '@/modules/trips/booking';

import type { HistoryRow } from './queries';

/**
 * Лист «Журнал выездов» — по образцу бумажного журнала, который ведётся в
 * каждой машине (`журнал выездов для бота.xlsx`): крупный заголовок и период,
 * строка с автомобилем, ниже таблица в рамке.
 *
 * Колонка, по которой отфильтровали, уходит в шапку, как в бумажном журнале:
 * в журнале машины нет колонки «Машина», в журнале водителя — «Водитель».
 *
 * Отдельно от route handler, чтобы ровно этот же код можно было прогнать на
 * тестовых данных скриптом, без вкладки Teams и без базы.
 */

export interface JournalOptions {
  since: string;
  until: string;
  carLabel: string | null;
  driverLabel: string | null;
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
  align: 'left' | 'center';
}

/** Если ехали без водителя, за рулём был автор заявки. */
function whoDrove(row: HistoryRow): string {
  return row.driverName ?? `${row.authorName} (сам)`;
}

const COLUMNS = {
  date: {
    header: 'Дата',
    width: 11,
    value: (row) => toDisplayDate(toMinskDate(new Date(row.startsAt))),
    align: 'center',
  },
  car: { header: 'Автомобиль', width: 24, value: (row) => row.carLabel ?? '—', align: 'left' },
  driver: { header: 'Водитель', width: 24, value: whoDrove, align: 'left' },
  author: { header: 'Сотрудник', width: 22, value: (row) => row.authorName, align: 'left' },
  route: { header: 'Город следования', width: 22, value: (row) => row.route, align: 'left' },
  start: {
    header: 'Пробег машины при выезде',
    width: 15,
    value: (row) => row.odometerStartKm ?? '',
    align: 'center',
  },
  end: {
    header: 'Пробег машины при возврате',
    width: 15,
    value: (row) => row.odometerEndKm ?? '',
    align: 'center',
  },
  fuel: {
    header: 'Заправка, ЛИТРЫ',
    width: 11,
    value: (row) => row.fuelLiters ?? '',
    align: 'center',
  },
  place: {
    header: 'Место заправки',
    width: 20,
    value: (row) => row.fuelPlace ?? '',
    align: 'left',
  },
  note: { header: 'Примечание', width: 30, value: (row) => row.returnNote ?? '', align: 'left' },
} satisfies Record<string, Column>;

const THIN: Partial<ExcelJS.Borders> = {
  top: { style: 'thin' },
  left: { style: 'thin' },
  bottom: { style: 'thin' },
  right: { style: 'thin' },
};

const HEADER_ROW = 6;

export function buildJournalWorkbook(rows: HistoryRow[], options: JournalOptions): ExcelJS.Workbook {
  // Отменённые поездки не выезжали — в журнал выездов они не попадают.
  // Журнал заполняется по порядку дней, а история на экране — от новых к старым.
  const closed = rows
    .filter((row) => row.status === 'closed')
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt));

  const columns: Column[] = [
    COLUMNS.date,
    ...(options.carLabel ? [] : [COLUMNS.car]),
    ...(options.driverLabel ? [] : [COLUMNS.driver]),
    COLUMNS.author,
    COLUMNS.route,
    COLUMNS.start,
    COLUMNS.end,
    COLUMNS.fuel,
    COLUMNS.place,
    COLUMNS.note,
  ];
  const last = columns.length;

  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Журнал выездов', {
    pageSetup: {
      orientation: 'landscape',
      paperSize: 9,
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      printTitlesRow: `${HEADER_ROW}:${HEADER_ROW}`,
    },
  });
  sheet.columns = columns.map((column) => ({ width: column.width }));

  const title = options.driverLabel && !options.carLabel ? 'ЖУРНАЛ ВЫЕЗДОВ ВОДИТЕЛЯ' : 'ЖУРНАЛ ВЫЕЗДОВ';
  sheet.mergeCells(1, 1, 1, last);
  sheet.getCell(1, 1).value = title;
  sheet.getCell(1, 1).font = { bold: true, size: 16 };
  sheet.getCell(1, 1).alignment = { horizontal: 'center' };
  sheet.getRow(1).height = 24;

  sheet.mergeCells(2, 1, 2, last);
  sheet.getCell(2, 1).value = periodTitle(options.since, options.until);
  sheet.getCell(2, 1).font = { bold: true, size: 14 };
  sheet.getCell(2, 1).alignment = { horizontal: 'center' };
  sheet.getRow(2).height = 21;

  // Строка 3: подпись слева жирным, значение — жирным курсивом, как в образце.
  const subject: [string, string] | null = options.carLabel
    ? ['Автомобиль, государственный номер:', options.carLabel]
    : options.driverLabel
      ? ['Водитель:', options.driverLabel]
      : null;

  if (subject) {
    sheet.mergeCells(3, 1, 3, 3);
    sheet.getCell(3, 1).value = subject[0];
    sheet.getCell(3, 1).font = { bold: true };
    sheet.mergeCells(3, 4, 3, Math.min(last, 6));
    sheet.getCell(3, 4).value = subject[1];
    sheet.getCell(3, 4).font = { bold: true, italic: true };
    sheet.getCell(3, 4).alignment = { horizontal: 'center' };
  } else {
    sheet.mergeCells(3, 1, 3, last);
    sheet.getCell(3, 1).value = 'Все автомобили и водители';
    sheet.getCell(3, 1).font = { bold: true };
  }

  const header = sheet.getRow(HEADER_ROW);
  columns.forEach((column, index) => {
    const cell = header.getCell(index + 1);
    cell.value = column.header;
    cell.font = { bold: true };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.border = THIN;
  });
  header.height = 45;

  closed.forEach((trip, offset) => {
    const row = sheet.getRow(HEADER_ROW + 1 + offset);
    columns.forEach((column, index) => {
      const cell = row.getCell(index + 1);
      cell.value = column.value(trip);
      cell.alignment = { horizontal: column.align, vertical: 'top', wrapText: true };
      cell.border = THIN;
    });
  });

  // Итог под таблицей, без рамки: для сверки топлива нужен пробег и литры за
  // период, а складывать их вручную по строкам — источник ошибок.
  const totalKm = closed.reduce((sum, row) => sum + (row.distanceKm ?? 0), 0);
  const totalFuel = closed.reduce((sum, row) => sum + (row.fuelLiters ?? 0), 0);
  const totalRow = HEADER_ROW + closed.length + 2;

  sheet.mergeCells(totalRow, 1, totalRow, last);
  sheet.getCell(totalRow, 1).value =
    `Итого за период: выездов ${closed.length}, пробег ${totalKm.toLocaleString('ru-RU')} км, ` +
    `заправлено ${(Math.round(totalFuel * 10) / 10).toLocaleString('ru-RU')} л`;
  sheet.getCell(totalRow, 1).font = { bold: true };

  return workbook;
}
