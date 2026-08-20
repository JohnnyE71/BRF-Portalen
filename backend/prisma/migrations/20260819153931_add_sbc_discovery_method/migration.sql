-- BRF-020A3: SBC:s publika hemsida-plattform (hemsida.sbc.se) fick en egen
-- DiscoveryProvider (SbcWebsiteProvider) - denna migration lägger bara till
-- ett nytt, additivt värde i den befintliga DiscoveryMethod-enumen. Ingen
-- befintlig data påverkas.
ALTER TYPE "DiscoveryMethod" ADD VALUE 'SBC';
