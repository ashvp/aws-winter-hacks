import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';

export type Lang = 'en' | 'ta' | 'hi';

export const LANG_LABELS: Record<Lang, string> = {
  en: 'EN',
  ta: 'தமிழ்',
  hi: 'हिन्दी',
};

const LANG_ORDER: Lang[] = ['en', 'ta', 'hi'];
const STORAGE_KEY = 'br_lang';

// Single flat English-keyed translation table for Tamil (தமிழ்) and Hindi (हिन्दी).
// Missing keys fall back automatically to the exact English string.
const TRANSLATIONS: Record<Exclude<Lang, 'en'>, Record<string, string>> = {
  ta: {
    // Nav & top bar
    'Blanket Run': 'போர்வை ஓட்டம்',
    Runs: 'பயணங்கள்',
    Map: 'வரைபடம்',
    Scan: 'ஸ்கேன்',
    Hubs: 'மையங்கள்',
    Shelters: 'தங்குமிடங்கள்',
    Activity: 'செயல்பாடு',
    Impact: 'தாக்கம்',
    'Demo Lab': 'டெமோ ஆய்வகம்',

    // Runs page
    'My Trip': 'என் பயணம்',
    Available: 'கையிருப்பு',
    stop: 'நிறுத்தம்',
    stops: 'நிறுத்தங்கள்',
    bundle: 'கட்டு',
    bundles: 'கட்டுகள்',
    'GPS on': 'GPS இயக்கத்தில்',
    GPS: 'GPS',
    'Open Navigation': 'வழிகாட்டுதலை திற',
    'No active runs yet.': 'செயலில் பயணங்கள் இல்லை.',
    'Browse available bundles': 'கிடைக்கும் கட்டுகளை பார்க்க',
    'Scan Pickup': 'எடுப்பு QR',
    'Scan Delivery': 'விநியோக QR',
    Release: 'விடுவி',
    'Shelter needs changed.': 'தங்குமிட தேவை மாறியது.',
    Reroute: 'மாற்று வழி',
    'Auto-fix': 'தானாக மாற்று',
    'All bundles are claimed.': 'அனைத்து கட்டுகளும் எடுக்கப்பட்டுள்ளன.',
    Claim: 'எடுக்கவும்',
    'Claiming...': 'எடுக்கப்படுகிறது...',
    'Show all': 'அனைத்தும் காட்டு',
    'Show less': 'குறைவாக காட்டு',

    // Map page
    Navigate: 'வழிசெலுத்து',
    'Routing...': 'கணிக்கிறது...',
    'Move GPS': 'GPS நகர்த்து',

    // Hubs page
    Pack: 'கட்டு செய்',
    All: 'அனைத்தும்',
    'Pack Bundle': 'புதிய கட்டு',
    Blankets: 'போர்வைகள்',
    Adult: 'பெரியோர்',
    Kids: 'குழந்தைகள்',
    'Note (optional)': 'குறிப்பு (விருப்பம்)',
    'Create & Show QR': 'உருவாக்கி QR காட்டு',
    'Creating...': 'உருவாக்குகிறது...',
    'Save Count': 'எண்ணிக்கையை சேமி',

    // Shelters page
    Request: 'கோரிக்கை',
    'Update Need': 'தேவை மாற்று',
    'New Request': 'புதிய கோரிக்கை',
    'Post Request': 'கோரிக்கை பதிவிடு',
    'Cancel Need': 'ரத்து செய்',
    Save: 'சேமி',
    delivered: 'வழங்கப்பட்டது',
    'on the way': 'வழியில் உள்ளது',
    tonight: 'இன்று இரவு',

    // Status & urgency
    Ready: 'தயார்',
    Reserved: 'முன்பதிவு',
    'In transit': 'வழியில்',
    Delivered: 'வழங்கப்பட்டது',
    Fulfilled: 'நிறைவு',
    Partial: 'பகுதி',
    Open: 'திறந்தது',
    Expired: 'காலாவதி',
    Cancelled: 'ரத்து',
    Returned: 'திருப்பப்பட்டது',
    Urgent: 'அவசரம்',
    High: 'முக்கியம்',
    Normal: 'சாதாரணம்',

    // Impact page
    'Public Impact': 'பொது தாக்கம்',
    'Items Delivered': 'வழங்கப்பட்ட பொருட்கள்',
    'In Transit': 'வழியில் உள்ளவை',
    'Double-Claims Blocked': 'தடுக்கப்பட்ட இரட்டை உரிமை',
    'Mid-Route Reroutes': 'மாற்று வழி பயணங்கள்',
    'Integrity verified': 'தரவு துல்லியம் உறுதி',
    'Check needed': 'சரிபார்ப்பு தேவை',

    // Demo Lab
    '20-Way Simultaneous Claim Race': '20-வழி ஒரே நேர உரிமை போட்டி',
    'Trigger Mid-Route Shelter Cut': 'வழிநடுவில் தேவை குறைப்பு',
    'Move Active Volunteer GPS (+30%)': 'தன்னார்வலர் GPS நகர்த்து (+30%)',
    'Expire Pending Claim Leases Now': 'காலாவதி முன்பதிவுகளை விடுவி',
    'Reset Demo Scenario': 'டெமோவை மீட்டமை',
    'Live City Autopilot': 'நேரடி நகர ஆட்டோபைலட்',
    Autopilot: 'ஆட்டோபைலட்',
    Stop: 'நிறுத்து',
  },
  hi: {
    // Nav & top bar
    'Blanket Run': 'ब्लैंकेट रन',
    Runs: 'ट्रिप',
    Map: 'नक्शा',
    Scan: 'स्कैन',
    Hubs: 'हब',
    Shelters: 'आश्रय',
    Activity: 'गतिविधि',
    Impact: 'प्रभाव',
    'Demo Lab': 'डेमो लैब',

    // Runs page
    'My Trip': 'मेरी ट्रिप',
    Available: 'उपलब्ध',
    stop: 'स्टॉप',
    stops: 'स्टॉप',
    bundle: 'बंडल',
    bundles: 'बंडल',
    'GPS on': 'GPS चालू',
    GPS: 'GPS',
    'Open Navigation': 'नेविगेशन खोलें',
    'No active runs yet.': 'अभी कोई सक्रिय ट्रिप नहीं है।',
    'Browse available bundles': 'उपलब्ध बंडल देखें',
    'Scan Pickup': 'पिकअप QR',
    'Scan Delivery': 'डिलीवरी QR',
    Release: 'छोड़ें',
    'Shelter needs changed.': 'आश्रय की ज़रूरत बदल गई।',
    Reroute: 'नया रास्ता',
    'Auto-fix': 'ऑटो-बदलें',
    'All bundles are claimed.': 'सभी बंडल क्लेम हो चुके हैं।',
    Claim: 'क्लेम करें',
    'Claiming...': 'हो रहा है...',
    'Show all': 'सभी देखें',
    'Show less': 'कम देखें',

    // Map page
    Navigate: 'नेविगेट करें',
    'Routing...': 'रूट बन रहा है...',
    'Move GPS': 'GPS बढ़ाएँ',

    // Hubs page
    Pack: 'पैक करें',
    All: 'सभी',
    'Pack Bundle': 'नया बंडल पैक करें',
    Blankets: 'कंबल',
    Adult: 'वयस्क',
    Kids: 'बच्चे',
    'Note (optional)': 'नोट (वैकल्पिक)',
    'Create & Show QR': 'बनाएँ और QR देखें',
    'Creating...': 'बन रहा है...',
    'Save Count': 'गिनती सेव करें',

    // Shelters page
    Request: 'माँग',
    'Update Need': 'ज़रूरत बदलें',
    'New Request': 'नई माँग',
    'Post Request': 'माँग भेजें',
    'Cancel Need': 'रद्द करें',
    Save: 'सेव करें',
    delivered: 'पहुँचाए गए',
    'on the way': 'रास्ते में',
    tonight: 'आज रात',

    // Status & urgency
    Ready: 'तैयार',
    Reserved: 'रिज़र्व',
    'In transit': 'रास्ते में',
    Delivered: 'पहुँचा',
    Fulfilled: 'पूरा हुआ',
    Partial: 'आंशिक',
    Open: 'खुला',
    Expired: 'समय समाप्त',
    Cancelled: 'रद्द',
    Returned: 'वापस',
    Urgent: 'अत्यावश्यक',
    High: 'उच्च',
    Normal: 'सामान्य',

    // Impact page
    'Public Impact': 'सार्वजनिक प्रभाव',
    'Items Delivered': 'पहुँचाए गए सामान',
    'In Transit': 'रास्ते में',
    'Double-Claims Blocked': 'रोके गए डबल-क्लेम',
    'Mid-Route Reroutes': 'बीच रास्ते रीरूट',
    'Integrity verified': 'डेटा सटीकता सत्यापित',
    'Check needed': 'जाँच आवश्यक',

    // Demo Lab
    '20-Way Simultaneous Claim Race': '20-लोग एक साथ क्लेम टेस्ट',
    'Trigger Mid-Route Shelter Cut': 'बीच रास्ते आश्रय माँग घटाएँ',
    'Move Active Volunteer GPS (+30%)': 'वॉलंटियर GPS आगे बढ़ाएँ (+30%)',
    'Expire Pending Claim Leases Now': 'पेंडिंग रिज़र्वेशन समाप्त करें',
    'Reset Demo Scenario': 'डेमो रीसेट करें',
    'Live City Autopilot': 'लाइव सिटी ऑटोपायलट',
    Autopilot: 'ऑटोपायलट',
    Stop: 'रोकें',
  },
};

interface LanguageContextValue {
  lang: Lang;
  setLang: (lang: Lang) => void;
  cycleLang: () => void;
  t: (english: string) => string;
}

const LanguageContext = createContext<LanguageContextValue>({
  lang: 'en',
  setLang: () => undefined,
  cycleLang: () => undefined,
  t: (s) => s,
});

function readInitialLang(): Lang {
  if (typeof window === 'undefined') return 'en';
  const saved = window.localStorage.getItem(STORAGE_KEY);
  if (saved === 'ta' || saved === 'hi' || saved === 'en') return saved;
  return 'en';
}

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(readInitialLang);

  useEffect(() => {
    document.documentElement.lang = lang;
    window.localStorage.setItem(STORAGE_KEY, lang);
  }, [lang]);

  const setLang = (next: Lang) => setLangState(next);
  const cycleLang = () =>
    setLangState((cur) => LANG_ORDER[(LANG_ORDER.indexOf(cur) + 1) % LANG_ORDER.length]);

  const t = (english: string): string => {
    if (lang === 'en') return english;
    return TRANSLATIONS[lang][english] ?? english;
  };

  return (
    <LanguageContext.Provider value={{ lang, setLang, cycleLang, t }}>
      {children}
    </LanguageContext.Provider>
  );
}

export function useLang(): LanguageContextValue {
  return useContext(LanguageContext);
}
