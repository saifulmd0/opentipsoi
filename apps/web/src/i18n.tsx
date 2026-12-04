/**
 * Bangla for the screens employees use: sign-in, the self-service portal,
 * payslips and attendance labels. Text is looked up by its English wording,
 * so anything not translated yet simply stays in English.
 */

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { bn as bnAttendance } from "./locales/bn-attendance";
import { bn as bnLeaveSchedules } from "./locales/bn-leave-schedules";
import { bn as bnPayroll } from "./locales/bn-payroll";
import { bn as bnPeopleSetup } from "./locales/bn-people-setup";
import { bnToday } from "./locales/bn-today";
import { bnIntegrations } from "./locales/bn-integrations";

export type Lang = "en" | "bn";
type Vars = Record<string, string | number>;

const BN: Record<string, string> = {
  // Sign-in
  "Attendance, leave and pay, straight from your Tipsoi devices.": "হাজিরা, ছুটি আর বেতন, সরাসরি আপনার Tipsoi ডিভাইস থেকে।",
  "Every punch counted the moment it happens": "প্রতিটি পাঞ্চ সঙ্গে সঙ্গে হিসাবে আসে",
  "Leave and payslips on every employee's phone": "প্রত্যেক কর্মীর ফোনে ছুটি আর বেতন স্লিপ",
  "Runs on your own computer: your data stays yours": "চলে আপনার নিজের কম্পিউটারে: তথ্য থাকে আপনার কাছেই",
  "Sign in to {company}": "{company}-এ সাইন ইন করুন",
  "Email or employee number": "ইমেইল বা কর্মী নম্বর",
  Password: "পাসওয়ার্ড",
  "Sign in": "সাইন ইন",
  "Signing in…": "সাইন ইন হচ্ছে…",
  "Forgot your password? Ask HR or an admin to reset it.": "পাসওয়ার্ড ভুলে গেছেন? HR বা অ্যাডমিনকে রিসেট করতে বলুন।",
  "Enter your code": "কোডটি দিন",
  "Open your authenticator app and type the six-digit code for OpenTipsoi.": "অথেনটিকেটর অ্যাপ খুলে OpenTipsoi-এর ছয় অঙ্কের কোডটি লিখুন।",
  Code: "কোড",
  "Checking…": "যাচাই হচ্ছে…",
  Back: "ফিরে যান",
  "Lost your phone? Ask an owner to turn off two-step sign-in for your account.": "ফোন হারিয়েছেন? আপনার অ্যাকাউন্টের টু-স্টেপ সাইন-ইন বন্ধ করতে মালিককে বলুন।",
  "Choose your own password": "নিজের পাসওয়ার্ড বেছে নিন",
  "Welcome, {name}. Replace the temporary password you were given.": "স্বাগতম, {name}। আপনাকে দেওয়া অস্থায়ী পাসওয়ার্ডটি বদলে নিন।",
  "Temporary password": "অস্থায়ী পাসওয়ার্ড",
  "New password": "নতুন পাসওয়ার্ড",
  "At least 10 characters.": "কমপক্ষে ১০টি অক্ষর।",
  "Save password": "পাসওয়ার্ড সংরক্ষণ করুন",
  "Saving…": "সংরক্ষণ হচ্ছে…",
  "Sign out": "সাইন আউট",
  // Portal navigation
  Home: "হোম",
  Attendance: "হাজিরা",
  Leave: "ছুটি",
  Payslips: "বেতন স্লিপ",
  "My team": "আমার টিম",
  Profile: "প্রোফাইল",
  "That page does not exist.": "এই পাতাটি নেই।",
  // Home
  "Hello, {name}": "শুভেচ্ছা, {name}",
  Today: "আজ",
  "This month": "এই মাস",
  "Leave left": "বাকি ছুটি",
  "Latest payslip": "সর্বশেষ বেতন স্লিপ",
  "None yet.": "এখনও নেই।",
  "In at {time}": "এসেছেন {time}-এ",
  "Shift starts {time}": "শিফট শুরু {time}-এ",
  ", out at {time}": ", বেরিয়েছেন {time}-এ",
  "My attendance": "আমার হাজিরা",
  present: "উপস্থিত",
  late: "দেরি",
  absent: "অনুপস্থিত",
  "on leave": "ছুটিতে",
  leave: "ছুটি",
  worked: "কাজ",
  overtime: "ওভারটাইম",
  "{n} waiting for approval": "{n}টি অনুমোদনের অপেক্ষায়",
  "Ask for leave": "ছুটির আবেদন",
  "Open payslip": "বেতন স্লিপ দেখুন",
  "for {month}": "{month} মাসের",
  "A leave request from your team is waiting for you.": "আপনার টিমের একটি ছুটির আবেদন আপনার অপেক্ষায়।",
  "{n} leave requests from your team are waiting for you.": "আপনার টিমের {n}টি ছুটির আবেদন আপনার অপেক্ষায়।",
  Review: "দেখুন",
  // Attendance
  "Worked out from your punches on the device. If a punch is missing, tell HR.": "ডিভাইসে আপনার পাঞ্চ থেকে হিসাব করা। কোনো পাঞ্চ বাদ পড়লে HR-কে জানান।",
  "Previous month": "আগের মাস",
  "Next month": "পরের মাস",
  "{n} min late": "{n} মিনিট দেরি",
  // Leave
  "My leave": "আমার ছুটি",
  "Days left for {year}, and leave you asked for.": "{year} সালের বাকি ছুটি এবং আপনার আবেদনগুলো।",
  "As needed": "প্রয়োজন অনুযায়ী",
  "{n} taken": "{n} দিন নেওয়া",
  "of {n} left": "{n} দিনের মধ্যে বাকি",
  "{n} waiting": "{n} দিন অপেক্ষায়",
  "From {date}": "{date} থেকে",
  "First day": "প্রথম দিন",
  "Last day": "শেষ দিন",
  Length: "সময়কাল",
  "Whole days": "পুরো দিন",
  "Half day: morning": "অর্ধদিবস: সকাল",
  "Half day: afternoon": "অর্ধদিবস: বিকাল",
  Reason: "কারণ",
  Optional: "ঐচ্ছিক",
  "Send request": "আবেদন পাঠান",
  "Sending…": "পাঠানো হচ্ছে…",
  "Sent: {days} of {type}.": "পাঠানো হয়েছে: {type}, {days}।",
  "Your line manager decides first, then HR.": "প্রথমে আপনার লাইন ম্যানেজার, তারপর HR সিদ্ধান্ত নেবেন।",
  "HR will decide.": "HR সিদ্ধান্ত নেবে।",
  "My requests": "আমার আবেদন",
  "You have not asked for leave yet.": "আপনি এখনও ছুটির আবেদন করেননি।",
  Withdraw: "প্রত্যাহার",
  "Note: {note}": "মন্তব্য: {note}",
  "{days} of {type}": "{type}, {days}",
  "{left} left before this, {after} after": "এর আগে বাকি {left}, পরে {after}",
  Waiting: "অপেক্ষমাণ",
  Approved: "অনুমোদিত",
  Rejected: "বাতিল",
  Cancelled: "প্রত্যাহার/বাতিল",
  "for line manager": "লাইন ম্যানেজারের কাছে",
  "for HR": "HR-এর কাছে",
  "OK'd by {name}": "{name} সম্মতি দিয়েছেন",
  "by {name}": "{name} কর্তৃক",
  morning: "সকাল",
  afternoon: "বিকাল",
  "1 day": "১ দিন",
  "{n} days": "{n} দিন",
  // Payslips
  "My payslips": "আমার বেতন স্লিপ",
  "Each month's payslip appears here once payroll for that month is final.": "মাসের বেতন চূড়ান্ত হলে সেই মাসের স্লিপ এখানে দেখা যাবে।",
  "No payslips yet.": "এখনও কোনো বেতন স্লিপ নেই।",
  "Paid {when}": "পরিশোধ {when}",
  "Save as PDF": "PDF হিসেবে সংরক্ষণ",
  "Payslip for {month}": "{month} মাসের বেতন স্লিপ",
  "Days in month": "মাসের দিন",
  "Days employed": "চাকরির দিন",
  Present: "উপস্থিত",
  Absent: "অনুপস্থিত",
  Late: "দেরি",
  Overtime: "ওভারটাইম",
  Earnings: "আয়",
  Deductions: "কর্তন",
  "Total earnings": "মোট আয়",
  "Total deductions": "মোট কর্তন",
  None: "নেই",
  "Net pay": "নিট বেতন",
  "Employee's signature": "কর্মীর স্বাক্ষর",
  "Authorised signature": "অনুমোদিত স্বাক্ষর",
  "Paid by {method}": "পরিশোধের মাধ্যম: {method}",
  "Monthly gross salary {amount}.": "মাসিক মোট বেতন {amount}।",
  "The company adds {amount} to your provident fund.": "কোম্পানি আপনার প্রভিডেন্ট ফান্ডে {amount} যোগ করে।",
  cash: "নগদ",
  bank: "ব্যাংক",
  "mobile wallet": "মোবাইল ওয়ালেট",
  "Basic salary": "মূল বেতন",
  "House rent": "বাড়ি ভাড়া",
  "Medical allowance": "চিকিৎসা ভাতা",
  Conveyance: "যাতায়াত ভাতা",
  "Food allowance": "খাদ্য ভাতা",
  "Income tax (TDS)": "আয়কর (উৎসে কর্তন)",
  Absence: "অনুপস্থিতি",
  "Unpaid leave": "বিনা বেতনে ছুটি",
  "Late arrival": "দেরিতে আসা",
  "Provident fund": "প্রভিডেন্ট ফান্ড",
  "Salary advance": "অগ্রিম বেতন",
  "Loan instalment": "ঋণের কিস্তি",
  // Team
  "People who report to you. Leave you approve goes on to HR for the final decision.": "যাঁরা আপনার অধীনে কাজ করেন। আপনি অনুমোদন দিলে চূড়ান্ত সিদ্ধান্তের জন্য তা HR-এর কাছে যায়।",
  "Waiting for you": "আপনার অপেক্ষায়",
  Approve: "অনুমোদন",
  Reject: "বাতিল",
  "in {time}": "এসেছেন {time}",
  // Profile
  "Contact details": "যোগাযোগের তথ্য",
  "Other details, such as your name, bank account and job, are changed by HR.": "নাম, ব্যাংক হিসাব, পদবি ইত্যাদি HR পরিবর্তন করে।",
  "Mobile number": "মোবাইল নম্বর",
  "Present address": "বর্তমান ঠিকানা",
  "Emergency contact": "জরুরি যোগাযোগ",
  Name: "নাম",
  Relation: "সম্পর্ক",
  Phone: "ফোন",
  Save: "সংরক্ষণ",
  "Saved.": "সংরক্ষিত হয়েছে।",
  "Joined {date}": "যোগদান {date}",
  "Line manager: {name}": "লাইন ম্যানেজার: {name}",
  "Current password": "বর্তমান পাসওয়ার্ড",
  "Change password": "পাসওয়ার্ড বদলান",
  "Changed. Other browsers were signed out.": "বদলানো হয়েছে। অন্য ব্রাউজারগুলো থেকে সাইন আউট করা হয়েছে।",
  "Two-step sign-in": "টু-স্টেপ সাইন-ইন",
  "Optional: ask for a code from your phone after your password.": "ঐচ্ছিক: পাসওয়ার্ডের পর ফোনের একটি কোড চাওয়া হবে।",
  "Set up two-step sign-in": "টু-স্টেপ সাইন-ইন চালু করুন",
  // The standard leave types (names set by HR stay as they are).
  "Casual leave": "নৈমিত্তিক ছুটি",
  "Sick leave": "অসুস্থতাজনিত ছুটি",
  "Earned leave": "অর্জিত ছুটি",
  "Maternity leave": "মাতৃত্বকালীন ছুটি",
  "Leave without pay": "বিনা বেতনে ছুটি",
  // Day statuses
  "Not in yet": "এখনও আসেননি",
  "Not started": "শুরু হয়নি",
  "Half day": "অর্ধদিবস",
  "Day off": "ছুটির দিন",
  Holiday: "সরকারি ছুটি",
  "Worked a day off": "ছুটির দিনে কাজ",
  "On leave": "ছুটিতে",
  "Not employed": "চাকরিতে ছিলেন না",
  "In now": "এখন অফিসে",
  "No out punch": "বের হওয়ার পাঞ্চ নেই",
  "No in punch": "প্রবেশের পাঞ্চ নেই",
  "Left early": "আগে চলে গেছেন",
  "Hand-added punch": "হাতে যোগ করা পাঞ্চ",
};

const DICTS: Record<Lang, Record<string, string>> = {
  en: {},
  // The portal's own words win where the same English text is translated twice.
  bn: { ...bnIntegrations, ...bnToday, ...bnPeopleSetup, ...bnPayroll, ...bnLeaveSchedules, ...bnAttendance, ...BN },
};

function fill(text: string, vars?: Vars): string {
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (m, k: string) => (vars[k] !== undefined ? String(vars[k]) : m));
}

const Ctx = createContext<{ lang: Lang; setLang: (l: Lang) => void }>({ lang: "en", setLang: () => undefined });

const stored = (): Lang => (typeof localStorage !== "undefined" && localStorage.getItem("ot-lang") === "bn" ? "bn" : "en");
if (typeof document !== "undefined") document.documentElement.lang = stored();

export function LangProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(stored);
  const setLang = useCallback((l: Lang) => {
    localStorage.setItem("ot-lang", l);
    // Set before re-rendering: date helpers in format.ts read it.
    document.documentElement.lang = l;
    setLangState(l);
  }, []);
  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);
  return <Ctx.Provider value={{ lang, setLang }}>{children}</Ctx.Provider>;
}

export function useLang() {
  return useContext(Ctx);
}

/** t("Hello, {name}", { name }) in the chosen language. */
export function useT() {
  const { lang } = useContext(Ctx);
  return useCallback((text: string, vars?: Vars) => fill(DICTS[lang][text] ?? text, vars), [lang]);
}

/** English / বাংলা switch. */
export function LangSwitch() {
  const { lang, setLang } = useLang();
  return (
    <button type="button" className="quiet lang-switch" onClick={() => setLang(lang === "bn" ? "en" : "bn")} lang={lang === "bn" ? "en" : "bn"}>
      {lang === "bn" ? "English" : "বাংলা"}
    </button>
  );
}

const keyDate = (key: string) => new Date(`${key}T00:00:00Z`);
const fmt = (locale: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, { timeZone: "UTC", ...o });
const FORMATS = {
  en: { month: fmt("en-GB", { month: "long", year: "numeric" }), short: fmt("en-GB", { weekday: "short", day: "numeric", month: "short" }), long: fmt("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" }) },
  bn: { month: fmt("bn-BD", { month: "long", year: "numeric" }), short: fmt("bn-BD", { weekday: "short", day: "numeric", month: "short" }), long: fmt("bn-BD", { weekday: "long", day: "numeric", month: "long", year: "numeric" }) },
};

/** Dates and day counts in the chosen language. */
export function useDates() {
  const { lang } = useContext(Ctx);
  const t = useT();
  const f = FORMATS[lang];
  return {
    monthLabel: (month: string) => f.month.format(keyDate(`${month}-01`)),
    shortDay: (key: string) => f.short.format(keyDate(key)).replace(",", ""),
    longDay: (key: string) => f.long.format(keyDate(key)).replace(",", ""),
    span: (from: string, to: string) => (from === to ? f.short.format(keyDate(from)).replace(",", "") : `${f.short.format(keyDate(from)).replace(",", "")} – ${f.short.format(keyDate(to)).replace(",", "")}`),
    days: (n: number) => {
      const whole = Math.floor(n);
      const half = n - whole >= 0.5;
      const text = `${whole === 0 && half ? "" : whole}${half ? "½" : ""}`;
      return n === 1 ? t("1 day") : t("{n} days", { n: text });
    },
  };
}
