import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /**
   * Next dev-servern blockerar sedan Next 15.2 cross-origin-anrop mot sina
   * interna dev-resurser (`/_next/static/*`, HMR) och svarar 403 om anropets
   * `Origin` inte finns i denna lista. Standardlistan täcker bara `localhost`.
   *
   * Konsekvensen när portalen öppnades via `http://127.0.0.1:3100` var
   * förrädisk: sidans SSR-HTML levererades normalt (HTTP 200), men varje
   * klient-chunk fick 403, så JavaScript kördes aldrig och sidorna fastnade
   * permanent på sin laddningstext ("Laddar översikt…") utan felmeddelande.
   * Felet var dessutom osynligt för `curl`, eftersom curl inte skickar någon
   * `Origin`-header - samma URL gav 200 utan header och 403 med.
   *
   * `localhost` och `127.0.0.1` är samma maskin men ALDRIG samma origin för
   * webbläsaren. Båda skrivsätten måste därför anges uttryckligen.
   */
  allowedDevOrigins: ["localhost", "127.0.0.1"],
};

export default nextConfig;
