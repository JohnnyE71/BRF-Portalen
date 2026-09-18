-- BRF-101: strukturerad händelselogg för Deep Checks "Aktivitet i realtid".
--
-- Rent additiv: en nullable JSONB-kolumn på en tabell som infördes i BRF-100.
-- Ingen befintlig kolumn, rad eller tabell ändras. `step_history` är kvar
-- oförändrad och beskriver stegens slutstatus; `events` beskriver förloppet.
ALTER TABLE "brf_deep_check_run" ADD COLUMN "events" JSONB;
