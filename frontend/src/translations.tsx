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
export const TRANSLATIONS: Record<Exclude<Lang, 'en'>, Record<string, string>> = {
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
    'Skip to main content': 'முக்கிய உள்ளடக்கத்திற்கு செல்',

    // Item units & common tokens
    blanket: 'போர்வை',
    blankets: 'போர்வைகள்',
    jacket: 'ஜாக்கெட்',
    jackets: 'ஜாக்கெட்டுகள்',
    '0 items': '0 பொருட்கள்',
    now: 'இப்போது',
    'To:': 'இலக்கு:',
    needs: 'தேவை',
    active: 'செயலில்',
    completed: 'முடிந்தது',
    'expired auto-released': 'காலாவதியாகி விடுவிக்கப்பட்டது',
    added: 'சேர்க்கப்பட்டது',
    skipped: 'தவிர்க்கப்பட்டது',
    Close: 'மூடு',
    Retry: 'மீண்டும் முயற்சி',
    Done: 'முடிந்தது',

    // Runs page & distance filter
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
    'Claim to Trip': 'பயணத்தில் சேர்',
    'Near me': 'அருகில்',
    'All distances': 'அனைத்து தூரம்',
    'Within 5 km': '5 கி.மீ உள்ளே',
    'Within 10 km': '10 கி.மீ உள்ளே',
    'No bundles within this distance.': 'இந்த தூரத்தில் கட்டுகள் இல்லை.',
    'Show all distances': 'அனைத்து தூரமும் காட்டு',

    // Map & navigation
    Navigate: 'வழிசெலுத்து',
    'Routing...': 'கணிக்கிறது...',
    'Move GPS': 'GPS நகர்த்து',
    Car: 'கார்',
    Bike: 'பைக்',
    Walk: 'நடை',

    // Hubs page & modals
    Pack: 'கட்டு செய்',
    All: 'அனைத்தும்',
    'Pack Bundle': 'புதிய கட்டு',
    Blankets: 'போர்வைகள்',
    Adult: 'பெரியோர்',
    Kids: 'குழந்தைகள்',
    'Adult Jkt': 'பெரியோர் ஜாக்கெட்',
    'Kids Jkt': 'குழந்தை ஜாக்கெட்',
    'Note (optional)': 'குறிப்பு (விருப்பம்)',
    'Create & Show QR': 'உருவாக்கி QR காட்டு',
    'Creating...': 'உருவாக்குகிறது...',
    Recount: 'மீண்டும் எண்ணு',
    'Save Count': 'எண்ணிக்கையை சேமி',

    // Shelters page & modals
    Request: 'கோரிக்கை',
    'Update Need': 'தேவை மாற்று',
    'New Request': 'புதிய கோரிக்கை',
    'Post Request': 'கோரிக்கை பதிவிடு',
    'Posting...': 'பதிவிடுகிறது...',
    'Cancel Need': 'ரத்து செய்',
    Save: 'சேமி',
    delivered: 'வழங்கப்பட்டது',
    'on the way': 'வழியில் உள்ளது',
    tonight: 'இன்று இரவு',
    'Shelter Door QR': 'தங்குமிட கதவு QR',
    'Incoming runs': 'வரும் பயணங்கள்',
    'Report overdue': 'தாமதம் என அறிவி',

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

    // Impact page & Delivery Receipt
    'Public Impact': 'பொது தாக்கம்',
    'Items Delivered': 'வழங்கப்பட்ட பொருட்கள்',
    'In Transit': 'வழியில் உள்ளவை',
    'Double-Claims Blocked': 'தடுக்கப்பட்ட இரட்டை உரிமை',
    'Mid-Route Reroutes': 'மாற்று வழி பயணங்கள்',
    'Integrity verified': 'தரவு துல்லியம் உறுதி',
    'Check needed': 'சரிபார்ப்பு தேவை',
    'Delivery Confirmed': 'விநியோகம் உறுதியானது',
    'View Impact': 'தாக்கத்தை பார்க்க',
    'Verified QR handoff': 'QR ஒப்படைப்பு உறுதி',

    // Offline & sync banner
    'Offline — showing last saved data': 'ஆஃப்லைன் — கடைசி தரவு காட்டப்படுகிறது',
    'Connection issue': 'இணைப்பு சிக்கல்',
    'Reconnecting...': 'மீண்டும் இணைகிறது...',

    // QR modal & scanner
    'Copy Code': 'குறியீட்டை நகலெடு',
    Copied: 'நகலெடுக்கப்பட்டது',
    'Print Label': 'லேபிள் அச்சிடு',
    'Scan with phone camera inside Blanket Run to verify custody & stock.':
      'இருப்பு மற்றும் ஒப்படைப்பை உறுதிசெய்ய உங்கள் போன் கேமரா மூலம் ஸ்கேன் செய்யவும்.',
    'Verify Pickup QR': 'எடுப்பு QR சரிபார்',
    'Verify Delivery QR': 'விநியோக QR சரிபார்',
    'Scan Bundle or Shelter QR': 'கட்டு அல்லது தங்குமிட QR ஸ்கேன்',
    'Scan the bag sticker to start IN_TRANSIT & GPS tracking':
      'பயணத்தையும் GPS கண்காணிப்பையும் தொடங்க பை QR-ஐ ஸ்கேன் செய்யவும்',
    'Scan either the bag QR OR the shelter door QR':
      'பை QR அல்லது தங்குமிட கதவு QR-ஐ ஸ்கேன் செய்யவும்',
    'Check contents, custody trail, or claim on the spot':
      'உள்ளடக்கத்தை பார்க்கவும் அல்லது உடனே உரிமை கோரவும்',
    'Use your phone camera to scan printed QR labels, or type the short code below.':
      'அச்சிடப்பட்ட QR-ஐ கேமரா மூலம் ஸ்கேன் செய்யவும் அல்லது குறியீட்டை கீழே உள்ளிடவும்.',
    'Start Camera Scanner': 'கேமரா ஸ்கேனர் தொடங்கு',
    'Stop camera': 'கேமராவை நிறுத்து',
    'Confirm Actual Physical Count (reconciles variance)':
      'உண்மையான எண்ணிக்கையை உறுதிசெய்யவும்',
    'Quantity Dropped': 'வழங்கப்பட்ட அளவு',
    'Send remaining items to shelter:': 'மீதமுள்ள பொருட்களை அனுப்பும் தங்குமிடம்:',
    'Type B101 or BR:SHL-YAMUNA': 'B101 அல்லது BR:SHL-YAMUNA உள்ளிடவும்',
    Lookup: 'தேடு',
    Verify: 'சரிபார்',
    'Quick Demo Scan Chips': 'விரைவு டெமோ QR',
    'Claim This Bundle Now': 'இந்த கட்டை உடனே எடு',
    'Chain of Custody Timeline': 'ஒப்படைப்பு வரலாறு',

    // Reroute modal
    'Mid-Route Reroute': 'வழிநடு மாற்றுப்பாதை',
    'Pre-Pickup Reassign': 'எடுப்பு முன் மறுஒதுக்கீடு',
    'Split Delivery': 'பிரித்து வழங்கு',
    'Nearby Shelters Needing Your Items': 'உங்கள் பொருட்கள் தேவைப்படும் அருகில் உள்ள தங்குமிடங்கள்',
    'BEST MATCH': 'சிறந்த தேர்வு',
    '0 km detour · ON YOUR ROUTE': '0 கி.மீ கூடுதல் · உங்கள் வழியில்',
    FairShare: 'சமபங்கு',
    'Redirecting...': 'மாற்றுகிறது...',
    'Redirect Run': 'பயணத்தை மாற்று',
    'Return Bundle': 'கட்டை திருப்பு',
    'No other open requests match these items right now.':
      'இந்த பொருட்களுக்கு பொருந்தும் வேறு கோரிக்கைகள் இல்லை.',

    // Demo Lab
    'Demo Lab & Conflict Simulator': 'டெமோ ஆய்வகம் & போட்டி சோதனை',
    'Prove concurrency locking, GPS tracking & mid-route rerouting live':
      'நேரடி பூட்டுதல், GPS மற்றும் மாற்று வழியை சோதிக்கவும்',
    'Active Hybrid Architecture': 'செயலில் உள்ள கட்டமைப்பு',
    'Start Live City Autopilot': 'நேரடி நகர ஆட்டோபைலட் தொடங்கு',
    'Stop Live City Autopilot': 'நேரடி நகர ஆட்டோபைலட் நிறுத்து',
    '20-Way Simultaneous Claim Race': '20-வழி ஒரே நேர உரிமை போட்டி',
    'Trigger Mid-Route Shelter Cut': 'வழிநடுவில் தேவை குறைப்பு',
    'Move Active Volunteer GPS (+30%)': 'தன்னார்வலர் GPS நகர்த்து (+30%)',
    'Expire Pending Claim Leases Now': 'காலாவதி முன்பதிவுகளை விடுவி',
    'Reset Demo Scenario': 'டெமோவை மீட்டமை',
    'Live City Autopilot': 'நேரடி நகர ஆட்டோபைலட்',
    Autopilot: 'ஆட்டோபைலட்',
    Stop: 'நிறுத்து',

    // Quick Guide
    'Quick Guide': 'விரைவு வழிகாட்டி',
    'Got it': 'புரிந்தது',
    'Open Demo Lab': 'டெமோ ஆய்வகம் திற',
    'Claim & Scan at Hub': 'மையத்தில் எடுத்து ஸ்கேன் செய்',
    'Pick a nearby bundle (locked atomically so no duplicates) and scan its bag QR at pickup.':
      'அருகிலுள்ள கட்டை தேர்வு செய்து (இரட்டை உரிமை தடுக்கப்படும்) எடுக்கும்போது அதன் QR-ஐ ஸ்கேன் செய்யவும்.',
    'Drive with Live Map & GPS': 'நேரடி வரைபடம் & GPS உடன் செல்',
    'Follow turn-by-turn routes. If a shelter cancels mid-route, tap Auto-fix to redirect fairly.':
      'வழிகாட்டுதலை பின்பற்றவும். தேவை மாறினால் தானாக மாற்று அழுத்தி அருகிலுள்ள தங்குமிடத்திற்கு அனுப்பவும்.',
    'Scan Door QR to Complete': 'கதவு QR ஸ்கேன் செய்து முடி',
    'Scan the shelter door QR on arrival to confirm handoff and update public impact live.':
      'வந்ததும் தங்குமிட கதவு QR-ஐ ஸ்கேன் செய்து ஒப்படைப்பை உறுதிப்படுத்தவும்.',

    // Auth, RBAC, TOTP, Offline Queue, Proof, PINs & Planner
    'Sign In': 'உள்நுழைக',
    'Sign Out': 'வெளியேறு',
    Register: 'பதிவு செய்',
    Username: 'பயனர் பெயர்',
    Password: 'கடவுச்சொல்',
    '6-digit TOTP': '6-இலக்க TOTP குறியீடு',
    'TOTP MFA': 'TOTP பாதுகாப்பு',
    Enabled: 'இயக்கப்பட்டது',
    'Setup pending': 'அமைப்பு நிலுவையில்',
    'Authenticator QR': 'அங்கீகார QR',
    'Suggested Plan': 'பரிந்துரைத்த திட்டம்',
    'Pickup PIN': 'எடுப்பு PIN',
    'Delivery PIN': 'விநியோக PIN',
    'Attach photo proof': 'புகைப்பட ஆதாரம் இணை',
    'Photo proof attached': 'புகைப்பட ஆதாரம் இணைக்கப்பட்டது',
    'Sync now': 'இப்போது ஒத்திசை',
    'queued offline': 'ஆஃப்லைனில் சேமிக்கப்பட்டது',
    'Saved offline — will sync automatically': 'ஆஃப்லைனில் சேமிக்கப்பட்டது — இணையம் வந்ததும் ஒத்திசையும்',
    Print: 'அச்சிடு',
    Coordinator: 'ஒருங்கிணைப்பாளர்',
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
    'Skip to main content': 'मुख्य सामग्री पर जाएँ',

    // Item units & common tokens
    blanket: 'कंबल',
    blankets: 'कंबल',
    jacket: 'जैकेट',
    jackets: 'जैकेट',
    '0 items': '0 सामान',
    now: 'अभी',
    'To:': 'गंतव्य:',
    needs: 'ज़रूरत',
    active: 'सक्रिय',
    completed: 'पूरे हुए',
    'expired auto-released': 'समय समाप्त होकर वापस छूटे',
    added: 'जोड़े गए',
    skipped: 'छोड़े गए',
    Close: 'बंद करें',
    Retry: 'फिर कोशिश करें',
    Done: 'हो गया',

    // Runs page & distance filter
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
    'Claim to Trip': 'ट्रिप में जोड़ें',
    'Near me': 'मेरे पास',
    'All distances': 'सभी दूरी',
    'Within 5 km': '5 किमी के अंदर',
    'Within 10 km': '10 किमी के अंदर',
    'No bundles within this distance.': 'इस दूरी में कोई बंडल नहीं मिला।',
    'Show all distances': 'सभी दूरी दिखाएँ',

    // Map & navigation
    Navigate: 'नेविगेट करें',
    'Routing...': 'रूट बन रहा है...',
    'Move GPS': 'GPS बढ़ाएँ',
    Car: 'कार',
    Bike: 'बाइक',
    Walk: 'पैदल',

    // Hubs page & modals
    Pack: 'पैक करें',
    All: 'सभी',
    'Pack Bundle': 'नया बंडल पैक करें',
    Blankets: 'कंबल',
    Adult: 'वयस्क',
    Kids: 'बच्चे',
    'Adult Jkt': 'वयस्क जैकेट',
    'Kids Jkt': 'बच्चों की जैकेट',
    'Note (optional)': 'नोट (वैकल्पिक)',
    'Create & Show QR': 'बनाएँ और QR देखें',
    'Creating...': 'बन रहा है...',
    Recount: 'दोबारा गिनें',
    'Save Count': 'गिनती सेव करें',

    // Shelters page & modals
    Request: 'माँग',
    'Update Need': 'ज़रूरत बदलें',
    'New Request': 'नई माँग',
    'Post Request': 'माँग भेजें',
    'Posting...': 'भेजा जा रहा है...',
    'Cancel Need': 'रद्द करें',
    Save: 'सेव करें',
    delivered: 'पहुँचाए गए',
    'on the way': 'रास्ते में',
    tonight: 'आज रात',
    'Shelter Door QR': 'आश्रय द्वार QR',
    'Incoming runs': 'आने वाली ट्रिप',
    'Report overdue': 'देरी की रिपोर्ट करें',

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

    // Impact page & Delivery Receipt
    'Public Impact': 'सार्वजनिक प्रभाव',
    'Items Delivered': 'पहुँचाए गए सामान',
    'In Transit': 'रास्ते में',
    'Double-Claims Blocked': 'रोके गए डबल-क्लेम',
    'Mid-Route Reroutes': 'बीच रास्ते रीरूट',
    'Integrity verified': 'डेटा सटीकता सत्यापित',
    'Check needed': 'जाँच आवश्यक',
    'Delivery Confirmed': 'डिलीवरी पूरी हुई',
    'View Impact': 'प्रभाव देखें',
    'Verified QR handoff': 'QR हैंडऑफ सत्यापित',

    // Offline & sync banner
    'Offline — showing last saved data': 'ऑफ़लाइन — आखिरी सेव डेटा दिख रहा है',
    'Connection issue': 'कनेक्शन में दिक्कत',
    'Reconnecting...': 'फिर से जुड़ रहा है...',

    // QR modal & scanner
    'Copy Code': 'कोड कॉपी करें',
    Copied: 'कॉपी हुआ',
    'Print Label': 'लेबल प्रिंट करें',
    'Scan with phone camera inside Blanket Run to verify custody & stock.':
      'स्टॉक और हैंडऑफ सत्यापित करने के लिए फोन कैमरे से स्कैन करें।',
    'Verify Pickup QR': 'पिकअप QR जाँचें',
    'Verify Delivery QR': 'डिलीवरी QR जाँचें',
    'Scan Bundle or Shelter QR': 'बंडल या आश्रय QR स्कैन करें',
    'Scan the bag sticker to start IN_TRANSIT & GPS tracking':
      'ट्रिप और GPS ट्रैकिंग शुरू करने के लिए बैग QR स्कैन करें',
    'Scan either the bag QR OR the shelter door QR':
      'बैग QR या आश्रय द्वार QR स्कैन करें',
    'Check contents, custody trail, or claim on the spot':
      'सामान देखें, इतिहास जाँचें या तुरंत क्लेम करें',
    'Use your phone camera to scan printed QR labels, or type the short code below.':
      'प्रिंटेड QR को कैमरे से स्कैन करें या नीचे छोटा कोड लिखें।',
    'Start Camera Scanner': 'कैमरा स्कैनर शुरू करें',
    'Stop camera': 'कैमरा बंद करें',
    'Confirm Actual Physical Count (reconciles variance)':
      'सही भौतिक गिनती की पुष्टि करें',
    'Quantity Dropped': 'उतारे गए सामान की संख्या',
    'Send remaining items to shelter:': 'बचे हुए सामान इस आश्रय भेजें:',
    'Type B101 or BR:SHL-YAMUNA': 'B101 या BR:SHL-YAMUNA लिखें',
    Lookup: 'खोजें',
    Verify: 'जाँचें',
    'Quick Demo Scan Chips': 'तुरंत डेमो QR',
    'Claim This Bundle Now': 'यह बंडल अभी क्लेम करें',
    'Chain of Custody Timeline': 'हैंडऑफ इतिहास',

    // Reroute modal
    'Mid-Route Reroute': 'बीच रास्ते नया रास्ता',
    'Pre-Pickup Reassign': 'पिकअप से पहले बदलाव',
    'Split Delivery': 'बाँटकर डिलीवरी करें',
    'Nearby Shelters Needing Your Items': 'पास के आश्रय जिन्हें ये सामान चाहिए',
    'BEST MATCH': 'सबसे अच्छा विकल्प',
    '0 km detour · ON YOUR ROUTE': '0 किमी अतिरिक्त · आपके रास्ते पर',
    FairShare: 'फेयरशेयर',
    'Redirecting...': 'बदल रहे हैं...',
    'Redirect Run': 'ट्रिप मोड़ें',
    'Return Bundle': 'बंडल वापस करें',
    'No other open requests match these items right now.':
      'अभी इन सामानों से मेल खाती कोई अन्य माँग नहीं है।',

    // Demo Lab
    'Demo Lab & Conflict Simulator': 'डेमो लैब और टेस्टर',
    'Prove concurrency locking, GPS tracking & mid-route rerouting live':
      'लॉकिंग, GPS और बीच रास्ते रीरूट लाइव टेस्ट करें',
    'Active Hybrid Architecture': 'सक्रिय हाइब्रिड आर्किटेक्चर',
    'Start Live City Autopilot': 'लाइव सिटी ऑटोपायलट शुरू करें',
    'Stop Live City Autopilot': 'लाइव सिटी ऑटोपायलट रोकें',
    '20-Way Simultaneous Claim Race': '20-लोग एक साथ क्लेम टेस्ट',
    'Trigger Mid-Route Shelter Cut': 'बीच रास्ते आश्रय माँग घटाएँ',
    'Move Active Volunteer GPS (+30%)': 'वॉलंटियर GPS आगे बढ़ाएँ (+30%)',
    'Expire Pending Claim Leases Now': 'पेंडिंग रिज़र्वेशन समाप्त करें',
    'Reset Demo Scenario': 'डेमो रीसेट करें',
    'Live City Autopilot': 'लाइव सिटी ऑटोपायलट',
    Autopilot: 'ऑटोपायलट',
    Stop: 'रोकें',

    // Quick Guide
    'Quick Guide': 'त्वरित गाइड',
    'Got it': 'समझ गया',
    'Open Demo Lab': 'डेमो लैब खोलें',
    'Claim & Scan at Hub': 'हब से क्लेम और स्कैन करें',
    'Pick a nearby bundle (locked atomically so no duplicates) and scan its bag QR at pickup.':
      'पास का बंडल चुनें (डबल-क्लेम नहीं होगा) और पिकअप पर बैग QR स्कैन करें।',
    'Drive with Live Map & GPS': 'लाइव मैप और GPS के साथ जाएँ',
    'Follow turn-by-turn routes. If a shelter cancels mid-route, tap Auto-fix to redirect fairly.':
      'रास्ता फॉलो करें। बीच में ज़रूरत बदले तो ऑटो-बदलें दबाकर सही आश्रय पर भेजें।',
    'Scan Door QR to Complete': 'डोर QR स्कैन कर डिलीवरी पूरी करें',
    'Scan the shelter door QR on arrival to confirm handoff and update public impact live.':
      'पहुँचने पर आश्रय द्वार QR स्कैन करें ताकि डिलीवरी और प्रभाव लाइव अपडेट हों।',

    // Auth, RBAC, TOTP, Offline Queue, Proof, PINs & Planner
    'Sign In': 'साइन इन',
    'Sign Out': 'साइन आउट',
    Register: 'रजिस्टर करें',
    Username: 'यूज़रनेम',
    Password: 'पासवर्ड',
    '6-digit TOTP': '6-अंकों का TOTP कोड',
    'TOTP MFA': 'TOTP सुरक्षा',
    Enabled: 'चालू है',
    'Setup pending': 'सेटअप बाकी',
    'Authenticator QR': 'ऑथेंटिकेटर QR',
    'Suggested Plan': 'सुझाया गया प्लान',
    'Pickup PIN': 'पिकअप PIN',
    'Delivery PIN': 'डिलीवरी PIN',
    'Attach photo proof': 'फ़ोटो सबूत जोड़ें',
    'Photo proof attached': 'फ़ोटो सबूत जुड़ गया',
    'Sync now': 'अभी सिंक करें',
    'queued offline': 'ऑफ़लाइन कतार में',
    'Saved offline — will sync automatically': 'ऑफ़लाइन सेव हुआ — नेट आने पर सिंक होगा',
    Print: 'प्रिंट',
    Coordinator: 'समन्वयक',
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
