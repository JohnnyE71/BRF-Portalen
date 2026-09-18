-- BRF-034: tre nya observationstyper på det redan befintliga FindingType-
-- enumet (samma princip som BRF-025B:s TV/bredband-tillägg) - basfakta,
-- ekonomiska nyckeltal och lån extraherade från årsredovisningar. Ren
-- additiv enum-utökning, ingen ny tabell/kolumn, ingen datamigrering.
ALTER TYPE "FindingType" ADD VALUE 'PROPERTY_FACTS_MENTION';
ALTER TYPE "FindingType" ADD VALUE 'KEY_METRICS_MENTION';
ALTER TYPE "FindingType" ADD VALUE 'LOAN_DEBT_MENTION';
