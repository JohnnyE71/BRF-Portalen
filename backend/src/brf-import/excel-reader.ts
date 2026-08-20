import ExcelJS from 'exceljs';
import { cellToString } from './parsers';

export interface ExcelRow {
  /** 1-indexerat radnummer i kalkylbladet (inkl. rubrikraden, dvs. första dataraden = 2). */
  rowNumber: number;
  values: Record<string, unknown>;
}

/**
 * Läser första bladet i en xlsx-fil och returnerar dataraderna som
 * {header -> cellvärde}-objekt. Öppnar filen READ-ONLY (exceljs skriver
 * aldrig tillbaka) — originalfilen modifieras aldrig.
 */
export async function readBrfExcelRows(filePath: string): Promise<ExcelRow[]> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(filePath);
  const worksheet = workbook.worksheets[0];
  if (!worksheet) {
    throw new Error(`Inget kalkylblad hittades i ${filePath}`);
  }

  const headerRow = worksheet.getRow(1);
  const headers: string[] = [];
  headerRow.eachCell({ includeEmpty: true }, (cell, colNumber) => {
    headers[colNumber] = cellToString(cell.value) ?? '';
  });

  const rows: ExcelRow[] = [];
  worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (rowNumber === 1) return;
    const values: Record<string, unknown> = {};
    let hasAnyValue = false;
    row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
      const header = headers[colNumber];
      if (!header) return;
      const cellValue = cell.value;
      // exceljs kan ge rika textobjekt ({richText: [...]}) eller formelresultat
      // ({result: ...}) - normalisera till ett enkelt primitivt värde/Date.
      let value: unknown = cellValue;
      if (
        cellValue &&
        typeof cellValue === 'object' &&
        !(cellValue instanceof Date)
      ) {
        if ('result' in cellValue) {
          value = (cellValue as { result: unknown }).result;
        } else if ('richText' in cellValue) {
          value = cellValue.richText.map((t) => t.text).join('');
        } else if ('text' in cellValue) {
          value = (cellValue as { text: unknown }).text;
        }
      }
      values[header] = value ?? null;
      if (cellToString(value) !== null) {
        hasAnyValue = true;
      }
    });
    if (hasAnyValue) {
      rows.push({ rowNumber, values });
    }
  });

  return rows;
}
