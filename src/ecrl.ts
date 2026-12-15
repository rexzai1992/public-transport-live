/* East Coast Rail Link (ECRL), phase 1: ITT Gombak – Kota Bharu.

   Not a feed. MRL publishes no GTFS or live data, so this is a short, dated
   fact sheet for the /ecrl page: stations, which ones Express trains serve,
   and the starting fares announced in October 2026. Every figure here was
   reported by Malaysian media from MRL / Transport Ministry announcements
   (ecrl.com.my itself refuses automated reads), so the page says so and
   sends people to the official site. No departure times are listed because
   none were published; when MRL publishes a timetable or an open feed, it
   belongs in a provider profile, not here. Update CHECKED_ON with any edit. */

export const ECRL_CHECKED_ON = "2026-12-15";
/* Phase 1 passenger service began on Saturday 12 December 2026 (launched by
   PM Anwar Ibrahim; Wikipedia and news reports, checked 2026-12-15). */
export const ECRL_OPENED_ON = "2026-12-12";
/* Remaining section, Gombak to Port Klang (Jalan Kastam), as reported. */
export const ECRL_PHASE2_TARGET = "January 2028";
export const ECRL_OFFICIAL_URL = "https://www.ecrl.com.my/";

export type EcrlStation = { name: string; state: string; express: boolean; note?: string };

/* South to north. */
export const ECRL_STATIONS: EcrlStation[] = [
  { name: "ITT Gombak", state: "Selangor", express: true, note: "next to Gombak LRT (Kelana Jaya Line)" },
  { name: "Bentong", state: "Pahang", express: false },
  { name: "Temerloh", state: "Pahang", express: false },
  { name: "Maran", state: "Pahang", express: false },
  { name: "Paya Besar", state: "Pahang", express: false },
  { name: "KotaSAS", state: "Pahang", express: true, note: "for Kuantan" },
  { name: "Kuantan Port City", state: "Pahang", express: false },
  { name: "Cherating", state: "Pahang", express: false },
  { name: "Chukai", state: "Terengganu", express: false },
  { name: "Kemasik", state: "Terengganu", express: false },
  { name: "Dungun", state: "Terengganu", express: false },
  { name: "Kuala Terengganu", state: "Terengganu", express: true },
  { name: "Bandar Permaisuri", state: "Terengganu", express: false },
  { name: "Jerteh", state: "Terengganu", express: false },
  { name: "Pasir Puteh", state: "Kelantan", express: false },
  { name: "Kota Bharu", state: "Kelantan", express: true }
];

/* Starting one-way economy fares from Gombak (RM), as announced. Dynamic:
   real prices vary by date, train and demand. */
export const ECRL_FARES: { to: string; transit: number; express: number }[] = [
  { to: "KotaSAS (Kuantan)", transit: 60, express: 68 },
  { to: "Kuala Terengganu", transit: 95, express: 110 },
  { to: "Kota Bharu", transit: 125, express: 147 }
];

export const ECRL_FAQ: [string, string][] = [
  ["Is the ECRL open?",
   "Yes. Passenger service on the first section, ITT Gombak (Selangor) to Kota Bharu (Kelantan), began on 12 December 2026. The trip takes about four hours. The rest of the line, from Gombak to Port Klang, is reported for January 2028. Check train times on ecrl.com.my or the official ECRL app."],
  ["How much is the ECRL from Gombak to Kota Bharu?",
   "Starting one-way economy fares announced in October 2026 are RM125 on Transit trains and RM147 on Express trains. Fares are dynamic, so the price depends on the date, the train and demand."],
  ["Which stations do ECRL Express trains stop at?",
   "Express trains stop only at ITT Gombak, KotaSAS (for Kuantan), Kuala Terengganu and Kota Bharu. Transit trains call at all 16 stations."],
  ["Where do I board the ECRL in Kuala Lumpur?",
   "At ITT Gombak, next to Gombak LRT station at the northern end of the Kelana Jaya Line. Ride the Kelana Jaya Line from KL Sentral or KLCC to Gombak."],
  ["Where can I buy ECRL tickets?",
   "Only through Malaysia Rail Link's official channels: ecrl.com.my and the official ECRL app. MRL has warned about fake ticket sites and resellers."],
  ["Does Public Transport Live show ECRL trains live?",
   "Not yet. MRL has not published an open timetable or a live train feed. ECRL times will be added once official data exists, labelled as scheduled — never shown as live tracking."]
];
