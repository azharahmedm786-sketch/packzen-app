/**
 * PackZen Assistant — Hindi & Kannada without any paid AI.
 *
 * 1. understand(): maps Hindi (Devanagari + Hinglish) and Kannada words to the
 *    English keywords the grounded engine already understands, and converts
 *    Devanagari/Kannada digits, so "2BHK शिफ्ट कितना?" or "ಪಾರ್ಸೆಲ್ 12 ಕಿಮೀ ಎಷ್ಟು"
 *    hit the same verified answers.
 * 2. localize(): rewrites the engine's answer in Hindi or Kannada from fixed,
 *    reviewed templates. Numbers, prices and contact details come from the same
 *    KB values as the English answers, so nothing can drift. Topics without a
 *    translation fall back to the English text with a one-line note.
 */
"use strict";
const KB = require("./assistant-kb");
const { inr, CONTACT, MOVE_PRICES, resolveLivePricing } = KB;

function detectLang(text) {
  const t = String(text || "");
  if (/[\u0C80-\u0CFF]/.test(t)) return "kn";
  if (/[\u0900-\u097F]/.test(t)) return "hi";
  if (/\b(kitna|kitne|kya|hai|nahi|chahiye|kab|kaise|mujhe|aap|bhai|paisa|ghar|saman|samaan|karna|karwana|batao|bataiye)\b/i.test(t)) return "hi";
  if (/\b(eshtu|yaavaga|beku|illa|namaskara|maney|mane|hogbeku|swalpa|heli|maadi)\b/i.test(t)) return "kn";
  return "en";
}

// [regex, english keywords] — appended to the text, never replacing it
const LEXICON = [
  // prices / questions
  [/कितना|कितने|कितनी|दाम|कीमत|रेट|चार्ज|खर्चा|kitna|kitne|kitni|kharcha|daam|keemat/i, " how much price "],
  [/ಎಷ್ಟು|ಬೆಲೆ|ದರ|ಚಾರ್ಜ್|ಖರ್ಚು|eshtu|bele|dara/i, " how much price "],
  // moving
  [/शिफ्ट|शिफ्टिंग|सामान|घर बदल|shift|saman|samaan|ghar badal/i, " moving shift "],
  [/ಶಿಫ್ಟ್|ಸ್ಥಳಾಂತರ|ಮನೆ ಬದಲ|ಸಾಮಾನು|mane shift/i, " moving shift "],
  [/ऑफिस|दफ्तर|ಆಫೀಸ್|ಕಚೇರಿ/i, " office relocation "],
  // booking
  [/बुक|बुकिंग|book karna|booking kaise|ಬುಕ್|ಬುಕಿಂಗ್/i, " book booking "],
  [/कैसे बुक|बुक कैसे|ಹೇಗೆ ಬುಕ್|ಬುಕ್ ಮಾಡುವುದು ಹೇಗೆ/i, " how to book "],
  [/मेरी बुकिंग|बुकिंग स्टेटस|ಬುಕಿಂಗ್ ಸ್ಥಿತಿ|ನನ್ನ ಬುಕಿಂಗ್|meri booking|booking status/i, " my booking status "],
  // cancel / refund / reschedule
  [/रद्द|कैंसल|cancel karna|ರದ್ದು|ಕ್ಯಾನ್ಸಲ್/i, " cancel "],
  [/रिफंड|पैसे वापस|paise wapas|ಹಣ ವಾಪಸ್|ರೀಫಂಡ್|ಮರುಪಾವತಿ/i, " refund "],
  [/तारीख बदल|डेट बदल|date badal|ದಿನಾಂಕ ಬದಲ|ಮುಂದೂಡ/i, " reschedule "],
  // payment
  [/पेमेंट|भुगतान|payment|ಪಾವತಿ|ಪೇಮೆಂಟ್/i, " payment pay "],
  [/पैसे कट|पैसा कट|paisa kat|paise kat|ಹಣ ಕಡಿತ|ಹಣ ಕಟ್/i, " money deducted "],
  // parcel
  [/पार्सल|कूरियर|parcel|courier|ಪಾರ್ಸೆಲ್|ಕೊರಿಯರ್/i, " parcel courier "],
  // packing
  [/पैकिंग|अनपैकिंग|डिब्बे|कार्टन|बबल रैप|स्ट्रैच फिल्म|पैक करवा|ಪ್ಯಾಕಿಂಗ್|ಅನ್‌ಪ್ಯಾಕಿಂಗ್|ಕಾರ್ಟನ್|ಬಾಕ್ಸ್/i, " packing boxes carton "],
  [/किलोमीटर|किमी|ಕಿಲೋಮೀಟರ್|ಕಿ\.?ಮೀ|ಕಿಮೀ/i, " km "],
  [/किलो|ಕೆ\.?ಜಿ|ಕಿಲೋ/i, " kg "],
  // home services
  [/एसी|ए\.सी|ಎಸಿ|ಏಸಿ/i, " ac service "],
  [/सफाई|क्लीनिंग|safai|ಸ್ವಚ್ಛ|ಕ್ಲೀನಿಂಗ್/i, " cleaning "],
  [/बिजली|इलेक्ट्रीशियन|bijli|ಎಲೆಕ್ಟ್ರಿಷಿಯನ್|ವಿದ್ಯುತ್/i, " electrician "],
  [/प्लंबर|नल|ಪ್ಲಂಬರ್|ನಲ್ಲಿ/i, " plumber "],
  [/बढ़ई|कारपेंटर|ಬಡಗಿ|ಕಾರ್ಪೆಂಟರ್/i, " carpenter "],
  [/टीवी|ಟಿವಿ/i, " tv "],
  [/वेबसाइट|वेब साइट|ವೆಬ್‌?ಸೈಟ್/i, " website "],
  [/वॉशिंग मशीन|वाशिंग मशीन|washing machine|ವಾಷಿಂಗ್ ಮೆಷಿನ್/i, " washing machine "],
  [/फ्रिज|फ्रीज|रेफ्रिजरेटर|ಫ್ರಿಜ್|ರೆಫ್ರಿಜರೇಟರ್/i, " fridge "],
  [/ठीक|रिपेयर|खराब|मरम्मत|ರಿಪೇರಿ|ಸರಿ ಮಾಡ|ಕೆಟ್ಟ/i, " repair "],
  [/पेंट|रंगाई|पुताई|ಪೇಂಟ್|ಬಣ್ಣ ಹಚ್ಚ/i, " painting "],
  // other topics
  [/सेवाएं|सर्विस|क्या करते|ಸೇವೆಗಳು|ಸರ್ವಿಸ್|ಏನು ಮಾಡುತ್ತೀರಿ/i, " what services "],
  [/इलाका|एरिया|कहां|पिनकोड|ಪ್ರದೇಶ|ಏರಿಯಾ|ಎಲ್ಲಿ|ಪಿನ್‌?ಕೋಡ್/i, " service area "],
  [/नंबर|संपर्क|फोन|कॉल|ಸಂಪರ್ಕ|ಫೋನ್|ನಂಬರ್|ಕರೆ/i, " contact phone "],
  [/वापस कॉल|कॉल बैक|call back|callback|ವಾಪಸ್ ಕರೆ|ಕಾಲ್ ಬ್ಯಾಕ್/i, " call me back "],
  [/नुकसान|टूट|डैमेज|ಹಾನಿ|ಮುರಿ|ಡ್ಯಾಮೇಜ್/i, " damage "],
  [/ट्रैक|कहाँ है|ಟ್ರ್ಯಾಕ್|ಎಲ್ಲಿದೆ/i, " track "],
  [/धन्यवाद|शुक्रिया|ಧನ್ಯವಾದ/i, " thanks "],
  [/नमस्ते|नमस्कार|ನಮಸ್ಕಾರ|ಹಲೋ/i, " hello "],
];
const DIGITS = { "०": "0", "१": "1", "२": "2", "३": "3", "४": "4", "५": "5", "६": "6", "७": "7", "८": "8", "९": "9",
  "೦": "0", "೧": "1", "೨": "2", "೩": "3", "೪": "4", "೫": "5", "೬": "6", "೭": "7", "೮": "8", "೯": "9" };

function understand(text) {
  let t = String(text || "").replace(/[०-९೦-೯]/g, (d) => DIGITS[d] || d);
  t = t.replace(/(\d+(?:\.\d+)?)\s*(किलोमीटर|किमी|ಕಿಲೋಮೀಟರ್|ಕಿ\.?ಮೀ|ಕಿಮೀ)/gi, "$1 km").replace(/(\d+(?:\.\d+)?)\s*(किलो|ಕೆ\.?ಜಿ|ಕಿಲೋ)/gi, "$1 kg");
  t = t.replace(/(\d)\s*(बीएचके|ಬಿಎಚ್‌?ಕೆ)/gi, "$1 bhk").replace(/(\d)\s*(आरके|ಆರ್‌?ಕೆ)/gi, "$1 rk");
  let extra = "";
  for (const [re, kw] of LEXICON) if (re.test(t)) extra += kw;
  // keep one question together: the engine splits on "?" and would answer the keywords separately
  return extra ? (t.replace(/[?？।]+/g, " ") + " " + extra).replace(/\s+/g, " ").trim() : t;
}

const range = (p) => p.to ? inr(p.from) + "–" + inr(p.to) : inr(p.from) + "+";
const sizeOf = (k, ctx) => {
  const moves = (ctx && ctx.pricing) ? resolveLivePricing(ctx).moves : MOVE_PRICES;
  return moves[k];
};

/* reviewed templates: { intent: { hi: fn, kn: fn } } */
const T = {
  greeting: { hi: () => "नमस्ते! मैं PackZen का वर्चुअल असिस्टेंट हूँ। मैं बेंगलुरु में शिफ्टिंग के दाम, बुकिंग, पेमेंट, कैंसलेशन और होम सर्विस में मदद कर सकता हूँ। बताइए, क्या चाहिए?",
              kn: () => "ನಮಸ್ಕಾರ! ನಾನು PackZen ನ ವರ್ಚುವಲ್ ಸಹಾಯಕ. ಬೆಂಗಳೂರಿನಲ್ಲಿ ಮನೆ ಶಿಫ್ಟಿಂಗ್ ದರ, ಬುಕಿಂಗ್, ಪಾವತಿ, ರದ್ದತಿ ಮತ್ತು ಹೋಮ್ ಸರ್ವಿಸ್‌ಗಳಲ್ಲಿ ಸಹಾಯ ಮಾಡಬಲ್ಲೆ. ಏನು ಬೇಕು?" },
  thanks: { hi: () => "आपका स्वागत है! और कुछ मदद चाहिए?", kn: () => "ಸ್ವಾಗತ! ಇನ್ನೇನಾದರೂ ಸಹಾಯ ಬೇಕೇ?" },
  services: { hi: () => "बेंगलुरु में PackZen की सेवाएं:\n• घर शिफ्टिंग (1 RK से विला तक) और ऑफिस शिफ्टिंग\n• सिंगल आइटम और बाइक ट्रांसपोर्ट\n• पैकिंग और अनपैकिंग\n• होम सर्विस: AC सर्विस/रिपेयर/इंस्टॉलेशन, वॉशिंग मशीन और फ्रिज रिपेयर\n• PackZen Digital से बिज़नेस वेबसाइट",
              kn: () => "ಬೆಂಗಳೂರಿನಲ್ಲಿ PackZen ಸೇವೆಗಳು:\n• ಮನೆ ಶಿಫ್ಟಿಂಗ್ (1 RK ಇಂದ ವಿಲ್ಲಾ ವರೆಗೆ) ಮತ್ತು ಆಫೀಸ್ ಶಿಫ್ಟಿಂಗ್\n• ಒಂದೇ ವಸ್ತು ಮತ್ತು ಬೈಕ್ ಸಾಗಣೆ\n• ಪ್ಯಾಕಿಂಗ್ ಮತ್ತು ಅನ್‌ಪ್ಯಾಕಿಂಗ್\n• ಹೋಮ್ ಸರ್ವಿಸ್: AC ಸರ್ವಿಸ್/ರಿಪೇರಿ/ಇನ್‌ಸ್ಟಾಲೇಶನ್, ವಾಷಿಂಗ್ ಮೆಷಿನ್ ಮತ್ತು ಫ್ರಿಜ್ ರಿಪೇರಿ\n• PackZen Digital ಮೂಲಕ ವ್ಯಾಪಾರ ವೆಬ್‌ಸೈಟ್" },
  price_general: {
    hi: (c) => { const m = (c && c.pricing) ? resolveLivePricing(c).moves : MOVE_PRICES; return `बेंगलुरु में लोकल शिफ्टिंग ${inr(m["1rk"].from)} से शुरू। आम तौर पर:\n• 1 BHK ${range(m["1bhk"])}\n• 2 BHK ${range(m["2bhk"])}\n• 3 BHK ${range(m["3bhk"])}\nसही दाम दूरी, मंज़िल और लिफ्ट, पैकिंग और सामान पर निर्भर है। बुकिंग फॉर्म पर एक मिनट में सटीक दाम मिल जाएगा — जो दिखेगा वही देना होगा।`; },
    kn: (c) => { const m = (c && c.pricing) ? resolveLivePricing(c).moves : MOVE_PRICES; return `ಬೆಂಗಳೂರಿನಲ್ಲಿ ಲೋಕಲ್ ಶಿಫ್ಟಿಂಗ್ ${inr(m["1rk"].from)} ಇಂದ ಆರಂಭ. ಸಾಮಾನ್ಯವಾಗಿ:\n• 1 BHK ${range(m["1bhk"])}\n• 2 BHK ${range(m["2bhk"])}\n• 3 BHK ${range(m["3bhk"])}\nನಿಖರ ದರ ದೂರ, ಮಹಡಿ ಮತ್ತು ಲಿಫ್ಟ್, ಪ್ಯಾಕಿಂಗ್ ಮತ್ತು ವಸ್ತುಗಳ ಮೇಲೆ ಅವಲಂಬಿತ. ಬುಕಿಂಗ್ ಫಾರ್ಮ್‌ನಲ್ಲಿ ಒಂದು ನಿಮಿಷದಲ್ಲಿ ನಿಖರ ದರ ಸಿಗುತ್ತದೆ — ತೋರಿಸಿದ ದರವೇ ಅಂತಿಮ.`; } },
  price_size: {
    hi: (c) => { const p = sizeOf(c.size, c); return p ? `${p.label} शिफ्टिंग: आम तौर पर ${range(p)} (${p.vehicle})। सही दाम दूरी, मंज़िल, लिफ्ट और पैकिंग पर निर्भर है — बुकिंग फॉर्म पर तुरंत देखें।` : null; },
    kn: (c) => { const p = sizeOf(c.size, c); return p ? `${p.label} ಶಿಫ್ಟಿಂಗ್: ಸಾಮಾನ್ಯವಾಗಿ ${range(p)} (${p.vehicle}). ನಿಖರ ದರ ದೂರ, ಮಹಡಿ, ಲಿಫ್ಟ್ ಮತ್ತು ಪ್ಯಾಕಿಂಗ್ ಮೇಲೆ ಅವಲಂಬಿತ — ಬುಕಿಂಗ್ ಫಾರ್ಮ್‌ನಲ್ಲಿ ತಕ್ಷಣ ನೋಡಿ.` : null; } },
  booking_how: { hi: () => "बुकिंग में करीब एक मिनट लगता है:\n1. “Get Moving Quote” दबाएं, पिकअप, ड्रॉप पता और तारीख डालें।\n2. घर का साइज़, गाड़ी और ऐड-ऑन चुनें — सटीक दाम दिखेगा।\n3. साइन इन करके ऑनलाइन एडवांस या पूरा पेमेंट करें।\nबुकिंग रेफरेंस तुरंत SMS और ईमेल पर मिलेगा।",
                 kn: () => "ಬುಕಿಂಗ್‌ಗೆ ಸುಮಾರು ಒಂದು ನಿಮಿಷ ಸಾಕು:\n1. “Get Moving Quote” ಒತ್ತಿ, ಪಿಕಪ್, ಡ್ರಾಪ್ ವಿಳಾಸ ಮತ್ತು ದಿನಾಂಕ ಹಾಕಿ.\n2. ಮನೆಯ ಗಾತ್ರ, ವಾಹನ ಮತ್ತು ಆಡ್-ಆನ್ ಆರಿಸಿ — ನಿಖರ ದರ ಕಾಣುತ್ತದೆ.\n3. ಸೈನ್ ಇನ್ ಮಾಡಿ ಆನ್‌ಲೈನ್‌ನಲ್ಲಿ ಮುಂಗಡ ಅಥವಾ ಪೂರ್ಣ ಪಾವತಿ ಮಾಡಿ.\nಬುಕಿಂಗ್ ರೆಫರೆನ್ಸ್ ತಕ್ಷಣ SMS ಮತ್ತು ಇಮೇಲ್‌ನಲ್ಲಿ ಬರುತ್ತದೆ." },
  payment: { hi: () => "पेमेंट Razorpay से सुरक्षित होता है — UPI, कार्ड और नेट बैंकिंग। बुकिंग के हिसाब से एडवांस या पूरा पेमेंट ऑनलाइन कर सकते हैं; बाकी रकम काम पूरा होने पर ली जाती है।",
             kn: () => "ಪಾವತಿ Razorpay ಮೂಲಕ ಸುರಕ್ಷಿತ — UPI, ಕಾರ್ಡ್ ಮತ್ತು ನೆಟ್ ಬ್ಯಾಂಕಿಂಗ್. ಬುಕಿಂಗ್ ಪ್ರಕಾರ ಮುಂಗಡ ಅಥವಾ ಪೂರ್ಣ ಮೊತ್ತ ಆನ್‌ಲೈನ್‌ನಲ್ಲಿ ಪಾವತಿಸಬಹುದು; ಉಳಿದ ಮೊತ್ತ ಕೆಲಸ ಮುಗಿದಾಗ." },
  payment_failed: { hi: () => "माफ़ कीजिए। अगर पैसे कट गए हैं तो दोबारा पेमेंट न करें। हमारा सिस्टम Razorpay पेमेंट को अपने-आप बुकिंग से जोड़ देता है, आमतौर पर कुछ मिनट में बुकिंग My Bookings में दिख जाती है। 15 मिनट बाद भी न दिखे तो अपना Razorpay पेमेंट ID (pay_ से शुरू) हमें भेजें।",
                    kn: () => "ಕ್ಷಮಿಸಿ. ಹಣ ಕಡಿತವಾಗಿದ್ದರೆ ಮತ್ತೆ ಪಾವತಿಸಬೇಡಿ. ನಮ್ಮ ವ್ಯವಸ್ಥೆ Razorpay ಪಾವತಿಯನ್ನು ಸ್ವಯಂಚಾಲಿತವಾಗಿ ಬುಕಿಂಗ್‌ಗೆ ಜೋಡಿಸುತ್ತದೆ; ಸಾಮಾನ್ಯವಾಗಿ ಕೆಲವು ನಿಮಿಷಗಳಲ್ಲಿ My Bookings ನಲ್ಲಿ ಕಾಣುತ್ತದೆ. 15 ನಿಮಿಷದ ನಂತರವೂ ಕಾಣದಿದ್ದರೆ ನಿಮ್ಮ Razorpay ಪಾವತಿ ID (pay_ ಇಂದ ಆರಂಭ) ನಮಗೆ ಕಳುಹಿಸಿ." },
  cancel_refund: { hi: () => `कैंसलेशन पॉलिसी:\n• शिफ्टिंग वाले दिन से पहले कभी भी: ऑनलाइन दिए पूरे पैसे वापस — कोई कटौती नहीं।\n• शिफ्टिंग वाले दिन: कृपया ${CONTACT.phone} पर कॉल करें।\n• पैकिंग शुरू होने के बाद: रिफंड नहीं।\nरिफंड उसी पेमेंट तरीके में 5–7 बैंक दिनों में आता है।`,
                   kn: () => `ರದ್ದತಿ ನೀತಿ:\n• ಶಿಫ್ಟಿಂಗ್ ದಿನಕ್ಕಿಂತ ಮೊದಲು ಯಾವಾಗ ಬೇಕಾದರೂ: ಆನ್‌ಲೈನ್‌ನಲ್ಲಿ ಪಾವತಿಸಿದ ಪೂರ್ಣ ಹಣ ವಾಪಸ್ — ಯಾವುದೇ ಕಡಿತವಿಲ್ಲ.\n• ಶಿಫ್ಟಿಂಗ್ ದಿನ: ದಯವಿಟ್ಟು ${CONTACT.phone} ಗೆ ಕರೆ ಮಾಡಿ.\n• ಪ್ಯಾಕಿಂಗ್ ಆರಂಭವಾದ ನಂತರ: ರೀಫಂಡ್ ಇಲ್ಲ.\nರೀಫಂಡ್ ಅದೇ ಪಾವತಿ ವಿಧಾನಕ್ಕೆ 5–7 ಬ್ಯಾಂಕ್ ದಿನಗಳಲ್ಲಿ ಬರುತ್ತದೆ.` },
  reschedule: { hi: () => `स्लॉट से 12 घंटे पहले तक तारीख मुफ्त बदल सकते हैं (उपलब्धता के अनुसार) — My Bookings में Reschedule या ${CONTACT.phone} पर कॉल करें।`,
                kn: () => `ಸ್ಲಾಟ್‌ಗೆ 12 ಗಂಟೆ ಮೊದಲು ವರೆಗೆ ದಿನಾಂಕವನ್ನು ಉಚಿತವಾಗಿ ಬದಲಿಸಬಹುದು (ಲಭ್ಯತೆಯಂತೆ) — My Bookings ನಲ್ಲಿ Reschedule ಅಥವಾ ${CONTACT.phone} ಗೆ ಕರೆ ಮಾಡಿ.` },
  damage: { hi: () => "PackZen शिफ्टिंग के दौरान हुआ नुकसान हमारी पॉलिसी के अनुसार कवर है — हर बुकिंग पर ₹10,000 तक (PackZen द्वारा पैक किए गए सामान के लिए)। डिलीवरी के 24 घंटे के अंदर My Bookings से फोटो के साथ रिपोर्ट करें।",
            kn: () => "PackZen ಶಿಫ್ಟಿಂಗ್ ವೇಳೆ ಆದ ಹಾನಿ ನಮ್ಮ ನೀತಿಯಂತೆ ಕವರ್ ಆಗುತ್ತದೆ — ಪ್ರತಿ ಬುಕಿಂಗ್‌ಗೆ ₹10,000 ವರೆಗೆ (PackZen ಪ್ಯಾಕ್ ಮಾಡಿದ ವಸ್ತುಗಳಿಗೆ). ಡೆಲಿವರಿಯ 24 ಗಂಟೆಗಳೊಳಗೆ My Bookings ನಿಂದ ಫೋಟೋ ಸಹಿತ ವರದಿ ಮಾಡಿ." },
  area: { hi: () => "हम बेंगलुरु में सेवा देते हैं: सभी 560xxx पिनकोड, साथ में होसकोटे, अनेकल, देवनहल्ली, सरजापुर और अत्तिबेले।\n• शिफ्टिंग बेंगलुरु से शुरू होनी चाहिए, पर भारत में कहीं भी जा सकती है।\n• होम सर्विस के लिए बेंगलुरु का पता चाहिए।",
          kn: () => "ನಾವು ಬೆಂಗಳೂರಿನಲ್ಲಿ ಸೇವೆ ನೀಡುತ್ತೇವೆ: ಎಲ್ಲಾ 560xxx ಪಿನ್‌ಕೋಡ್‌ಗಳು, ಜೊತೆಗೆ ಹೊಸಕೋಟೆ, ಆನೇಕಲ್, ದೇವನಹಳ್ಳಿ, ಸರ್ಜಾಪುರ ಮತ್ತು ಅತ್ತಿಬೆಲೆ.\n• ಶಿಫ್ಟಿಂಗ್ ಬೆಂಗಳೂರಿನಿಂದ ಆರಂಭವಾಗಬೇಕು, ಭಾರತದಲ್ಲಿ ಎಲ್ಲಿಗೆ ಬೇಕಾದರೂ ಹೋಗಬಹುದು.\n• ಹೋಮ್ ಸರ್ವಿಸ್‌ಗೆ ಬೆಂಗಳೂರಿನ ವಿಳಾಸ ಬೇಕು." },
  parcel: { hi: (c) => { const lp = resolveLivePricing(c); return `PackZen अब टू-व्हीलर पार्सल डिलीवरी नहीं देता। एक-दो सामान (सोफा, फ्रिज, बाइक या कुछ डिब्बे) के लिए मिनी मूव (${inr(lp.miniMovePrice)}, 5 सामान तक, 10 किमी के अंदर) या सिंगल-आइटम मूव बुक करें — पेमेंट से पहले सही दाम दिखेगा।`; },
            kn: (c) => { const lp = resolveLivePricing(c); return `PackZen ಈಗ ಟೂ-ವೀಲರ್ ಪಾರ್ಸೆಲ್ ಡೆಲಿವರಿ ನೀಡುವುದಿಲ್ಲ. ಒಂದೆರಡು ವಸ್ತುಗಳಿಗೆ (ಸೋಫಾ, ಫ್ರಿಜ್, ಬೈಕ್ ಅಥವಾ ಕೆಲವು ಡಬ್ಬಿಗಳು) ಮಿನಿ ಮೂವ್ (${inr(lp.miniMovePrice)}, 5 ವಸ್ತುಗಳವರೆಗೆ, 10 ಕಿಮೀ ಒಳಗೆ) ಅಥವಾ ಸಿಂಗಲ್-ಐಟಂ ಮೂವ್ ಬುಕ್ ಮಾಡಿ — ಪಾವತಿಗೆ ಮೊದಲು ನಿಖರ ದರ ಕಾಣುತ್ತದೆ.`; } },

  home_services: { hi: () => "हम बेंगलुरु में AC सर्विस, रिपेयर, इंस्टॉलेशन और गैस रिफिल, और वॉशिंग मशीन व फ्रिज रिपेयर देते हैं — दाम बुकिंग से पहले दिखते हैं।",
                   kn: () => "ನಾವು ಬೆಂಗಳೂರಿನಲ್ಲಿ AC ಸರ್ವಿಸ್, ರಿಪೇರಿ, ಇನ್‌ಸ್ಟಾಲೇಶನ್ ಮತ್ತು ಗ್ಯಾಸ್ ರೀಫಿಲ್, ಮತ್ತು ವಾಷಿಂಗ್ ಮೆಷಿನ್ ಹಾಗೂ ಫ್ರಿಜ್ ರಿಪೇರಿ ನೀಡುತ್ತೇವೆ — ದರ ಬುಕಿಂಗ್‌ಗೆ ಮೊದಲೇ ಕಾಣುತ್ತದೆ." },
  tracking: { hi: () => "ड्राइवर असाइन होने के बाद आप My Bookings में अपनी शिफ्टिंग देख सकते हैं, और ड्राइवर असाइन होने, सामान रास्ते में होने और काम पूरा होने पर SMS मिलेगा।",
              kn: () => "ಡ್ರೈವರ್ ನಿಯೋಜನೆಯಾದ ನಂತರ My Bookings ನಲ್ಲಿ ನಿಮ್ಮ ಶಿಫ್ಟಿಂಗ್ ನೋಡಬಹುದು; ಡ್ರೈವರ್ ನಿಯೋಜನೆ, ಸಾಮಾನು ಸಾಗಣೆ ಮತ್ತು ಕೆಲಸ ಮುಗಿದಾಗ SMS ಬರುತ್ತದೆ." },
  hours_contact: { hi: () => `PackZen से ${CONTACT.phone} (कॉल या WhatsApp) या ${CONTACT.email} पर संपर्क करें — सोम–रवि, सुबह 8 से रात 9 बजे तक।`,
                   kn: () => `PackZen ಅನ್ನು ${CONTACT.phone} (ಕರೆ ಅಥವಾ WhatsApp) ಅಥವಾ ${CONTACT.email} ಮೂಲಕ ಸಂಪರ್ಕಿಸಿ — ಸೋಮ–ಭಾನು, ಬೆಳಿಗ್ಗೆ 8 ರಿಂದ ರಾತ್ರಿ 9 ರವರೆಗೆ.` },
  human: { hi: () => `मैं हमारी टीम से किसी को आपकी मदद के लिए बुलाता हूँ। अपना नाम और नंबर छोड़ दीजिए, हम काम के घंटों में वापस कॉल करेंगे। आज ही ज़रूरी हो तो ${CONTACT.phone} पर कॉल करें।`,
           kn: () => `ನಮ್ಮ ತಂಡದವರು ನಿಮಗೆ ಸಹಾಯ ಮಾಡುತ್ತಾರೆ. ನಿಮ್ಮ ಹೆಸರು ಮತ್ತು ನಂಬರ್ ನೀಡಿ, ಕೆಲಸದ ಸಮಯದಲ್ಲಿ ವಾಪಸ್ ಕರೆ ಮಾಡುತ್ತೇವೆ. ಇಂದೇ ತುರ್ತು ಇದ್ದರೆ ${CONTACT.phone} ಗೆ ಕರೆ ಮಾಡಿ.` },
  website: { hi: (c) => { const d = resolveLivePricing(c).digital; return `PackZen बेंगलुरु के बिज़नेस के लिए वेबसाइट भी बनाता है:\n• स्टार्टर ${inr(d.starter)} — 5 पेज तक, मोबाइल-फ्रेंडली, WhatsApp और कॉल बटन, Google Maps, बेसिक SEO\n• बिज़नेस ${inr(d.business)} — 10 पेज तक, बुकिंग फॉर्म, Google Business सेटअप, 5 पेज SEO\n• बुकिंग / ऑनलाइन स्टोर — ${inr(d.ecommerce)} से, Razorpay पेमेंट के साथ\n• केयर प्लान ${inr(d.carePlanMonthly)}/माह (वैकल्पिक)\nडोमेन और होस्टिंग असल खर्च पर, 7–21 दिन में तैयार। मुफ्त सलाह: packzenblr.in/digital/`; },
             kn: (c) => { const d = resolveLivePricing(c).digital; return `PackZen ಬೆಂಗಳೂರಿನ ವ್ಯಾಪಾರಗಳಿಗೆ ವೆಬ್‌ಸೈಟ್ ಕೂಡ ಮಾಡುತ್ತದೆ:\n• ಸ್ಟಾರ್ಟರ್ ${inr(d.starter)} — 5 ಪುಟಗಳವರೆಗೆ, ಮೊಬೈಲ್‌ಗೆ ಹೊಂದುವ, WhatsApp ಮತ್ತು ಕರೆ ಬಟನ್, Google Maps, ಮೂಲ SEO\n• ಬಿಸಿನೆಸ್ ${inr(d.business)} — 10 ಪುಟಗಳವರೆಗೆ, ಬುಕಿಂಗ್ ಫಾರ್ಮ್, Google Business ಸೆಟಪ್, 5 ಪುಟ SEO\n• ಬುಕಿಂಗ್ / ಆನ್‌ಲೈನ್ ಸ್ಟೋರ್ — ${inr(d.ecommerce)} ರಿಂದ, Razorpay ಪಾವತಿ ಸಹಿತ\n• ಕೇರ್ ಪ್ಲಾನ್ ${inr(d.carePlanMonthly)}/ತಿಂಗಳು\nಡೊಮೇನ್ ಮತ್ತು ಹೋಸ್ಟಿಂಗ್ ನೈಜ ವೆಚ್ಚದಲ್ಲಿ, 7–21 ದಿನಗಳಲ್ಲಿ ಸಿದ್ಧ. ಉಚಿತ ಸಲಹೆ: packzenblr.in/digital/`; } },
  appliance_repair: { hi: (c) => { const a = resolveLivePricing(c).appliances; return `बेंगलुरु में वॉशिंग मशीन और फ्रिज सेवाएं:\n• वॉशिंग मशीन रिपेयर — ${inr(a.wmRepair)} विज़िट + जांच, रिपेयर का दाम काम से पहले बताया जाता है\n• वॉशिंग मशीन इंस्टॉलेशन ${inr(a.wmInstall)} · अनइंस्टॉल ${inr(a.wmUninstall)}\n• फ्रिज रिपेयर — ${inr(a.fridgeRepair)} विज़िट + जांच\n• फ्रिज गैस रिफिल ${inr(a.fridgeGas)} (लीक चेक के साथ)`; },
                      kn: (c) => { const a = resolveLivePricing(c).appliances; return `ಬೆಂಗಳೂರಿನಲ್ಲಿ ವಾಷಿಂಗ್ ಮೆಷಿನ್ ಮತ್ತು ಫ್ರಿಜ್ ಸೇವೆಗಳು:\n• ವಾಷಿಂಗ್ ಮೆಷಿನ್ ರಿಪೇರಿ — ${inr(a.wmRepair)} ಭೇಟಿ + ಪರಿಶೀಲನೆ, ರಿಪೇರಿ ದರ ಕೆಲಸಕ್ಕೆ ಮೊದಲೇ ತಿಳಿಸಲಾಗುತ್ತದೆ\n• ವಾಷಿಂಗ್ ಮೆಷಿನ್ ಅಳವಡಿಕೆ ${inr(a.wmInstall)} · ತೆಗೆಯುವುದು ${inr(a.wmUninstall)}\n• ಫ್ರಿಜ್ ರಿಪೇರಿ — ${inr(a.fridgeRepair)} ಭೇಟಿ + ಪರಿಶೀಲನೆ\n• ಫ್ರಿಜ್ ಗ್ಯಾಸ್ ರೀಫಿಲ್ ${inr(a.fridgeGas)} (ಲೀಕ್ ಪರಿಶೀಲನೆ ಸಹಿತ)`; } },
  painting: { hi: () => "PackZen अब पेंटिंग या TV वॉल माउंटिंग नहीं करता। हम घर और ऑफिस शिफ्टिंग, सिंगल-आइटम मूव, AC सर्विस और वॉशिंग मशीन/फ्रिज रिपेयर में मदद कर सकते हैं।",
              kn: () => "PackZen ಈಗ ಪೇಂಟಿಂಗ್ ಅಥವಾ TV ವಾಲ್ ಮೌಂಟಿಂಗ್ ಮಾಡುವುದಿಲ್ಲ. ಮನೆ ಮತ್ತು ಆಫೀಸ್ ಶಿಫ್ಟಿಂಗ್, ಸಿಂಗಲ್-ಐಟಂ ಮೂವ್, AC ಸರ್ವಿಸ್ ಮತ್ತು ವಾಷಿಂಗ್ ಮೆಷಿನ್/ಫ್ರಿಜ್ ರಿಪೇರಿಯಲ್ಲಿ ಸಹಾಯ ಮಾಡಬಲ್ಲೆವು." },

  no_cleaning: { hi: () => "माफ़ कीजिए — PackZen सफाई (क्लीनिंग) सेवा नहीं देता। हम घर शिफ्टिंग, AC और अप्लायंस रिपेयर में मदद कर सकते हैं।",
                 kn: () => "ಕ್ಷಮಿಸಿ — PackZen ಸ್ವಚ್ಛತೆ (ಕ್ಲೀನಿಂಗ್) ಸೇವೆ ನೀಡುವುದಿಲ್ಲ. ಮನೆ ಶಿಫ್ಟಿಂಗ್, AC ಮತ್ತು ಅಪ್ಲೈಯನ್ಸ್ ರಿಪೇರಿಯಲ್ಲಿ ಸಹಾಯ ಮಾಡಬಲ್ಲೆವು." },
  offers: { hi: (c) => { const lp = resolveLivePricing(c); return `अभी के ऑफर (हर बुकिंग पर एक छूट — जो ज़्यादा हो वही मिलेगी):\n• मिनी मूव ${inr(lp.miniMovePrice)} — 5 सामान तक, 10 किमी के अंदर, बिना पैकिंग। अपने-आप लगता है।\n• वीकडे सेवर ${lp.weekdayPct}% छूट — मंगल से गुरु, महीने की 5 से 25 तारीख के बीच। अपने-आप लगता है।\n• पहली शिफ्टिंग पर ${inr(lp.referralAmount)} छूट — ₹4,000 से ऊपर की बुकिंग पर कोड FIRSTMOVE।`; },
            kn: (c) => { const lp = resolveLivePricing(c); return `ಈಗಿನ ಆಫರ್‌ಗಳು (ಪ್ರತಿ ಬುಕಿಂಗ್‌ಗೆ ಒಂದು ರಿಯಾಯಿತಿ — ಹೆಚ್ಚಿನದೇ ಸಿಗುತ್ತದೆ):\n• ಮಿನಿ ಮೂವ್ ${inr(lp.miniMovePrice)} — 5 ವಸ್ತುಗಳವರೆಗೆ, 10 ಕಿಮೀ ಒಳಗೆ, ಪ್ಯಾಕಿಂಗ್ ಇಲ್ಲದೆ. ಸ್ವಯಂಚಾಲಿತ.\n• ವೀಕ್‌ಡೇ ಸೇವರ್ ${lp.weekdayPct}% ರಿಯಾಯಿತಿ — ಮಂಗಳ ರಿಂದ ಗುರುವಾರ, ತಿಂಗಳ 5 ರಿಂದ 25ರ ನಡುವೆ. ಸ್ವಯಂಚಾಲಿತ.\n• ಮೊದಲ ಶಿಫ್ಟಿಂಗ್‌ಗೆ ${inr(lp.referralAmount)} ರಿಯಾಯಿತಿ — ₹4,000 ಮೇಲ್ಪಟ್ಟ ಬುಕಿಂಗ್‌ಗೆ FIRSTMOVE ಕೋಡ್.`; } },
  parcel_price: { hi: (c) => T.parcel.hi(c), kn: (c) => T.parcel.kn(c) },
  no_handyman: { hi: () => "PackZen अब इलेक्ट्रीशियन, प्लंबर या कारपेंटर विज़िट नहीं देता। हमारे साथ शिफ्टिंग कर रहे हैं तो बुकिंग फॉर्म में फर्नीचर खोलने-जोड़ने या लाइट/फैन हटाने का ऐड-ऑन जोड़ सकते हैं। AC और वॉशिंग मशीन/फ्रिज सेवाएं जारी हैं।",
                 kn: () => "PackZen ಈಗ ಎಲೆಕ್ಟ್ರಿಷಿಯನ್, ಪ್ಲಂಬರ್ ಅಥವಾ ಕಾರ್ಪೆಂಟರ್ ಭೇಟಿ ನೀಡುವುದಿಲ್ಲ. ನಮ್ಮೊಂದಿಗೆ ಶಿಫ್ಟ್ ಮಾಡುತ್ತಿದ್ದರೆ ಬುಕಿಂಗ್ ಫಾರ್ಮ್‌ನಲ್ಲಿ ಫರ್ನಿಚರ್ ಬಿಚ್ಚುವ-ಜೋಡಿಸುವ ಅಥವಾ ಲೈಟ್/ಫ್ಯಾನ್ ತೆಗೆಯುವ ಆಡ್-ಆನ್ ಸೇರಿಸಬಹುದು. AC ಮತ್ತು ವಾಷಿಂಗ್ ಮೆಷಿನ್/ಫ್ರಿಜ್ ಸೇವೆಗಳು ಮುಂದುವರಿದಿವೆ." },
  booking_status: { hi: () => "बुकिंग देखने के लिए पहले साइन इन करें — प्राइवेसी के लिए बुकिंग सिर्फ उसी अकाउंट को दिखती है जिसने बुक की है।",
                    kn: () => "ಬುಕಿಂಗ್ ನೋಡಲು ಮೊದಲು ಸೈನ್ ಇನ್ ಮಾಡಿ — ಗೌಪ್ಯತೆಗಾಗಿ ಬುಕಿಂಗ್ ಮಾಡಿದ ಖಾತೆಗೆ ಮಾತ್ರ ಅದು ಕಾಣುತ್ತದೆ." },
  packing: { hi: (c) => { const pk = resolveLivePricing(c).packing; return `PackZen पैकिंग पैकेज (30 kg वजन सीमा नहीं है):\n• 1–5 सामान: ${inr(pk.upTo5Single)} सिंगल-लेयर (स्ट्रैच फिल्म) · ${inr(pk.upTo5Multi)} मल्टी-लेयर (फोम/बबल + स्ट्रैच फिल्म)\n• 6–10 सामान: ${inr(pk.upTo10Single)} सिंगल-लेयर · ${inr(pk.upTo10Multi)} मल्टी-लेयर\n• कार्टन बॉक्स (${pk.cartonDimensions}): ${inr(pk.cartonBox)}/बॉक्स अलग से\n• 10 से ज़्यादा सामान या बहुत भारी/नाज़ुक सामान के लिए मैनुअल कोट मिलता है।`; },
             kn: (c) => { const pk = resolveLivePricing(c).packing; return `PackZen ಪ್ಯಾಕಿಂಗ್ ಪ್ಯಾಕೇಜ್‌ಗಳು (30 kg ತೂಕ ಮಿತಿ ಇಲ್ಲ):\n• 1–5 ವಸ್ತುಗಳು: ${inr(pk.upTo5Single)} ಸಿಂಗಲ್-ಲೇಯರ್ (ಸ್ಟ್ರೆಚ್ ಫಿಲ್ಮ್) · ${inr(pk.upTo5Multi)} ಮಲ್ಟಿ-ಲೇಯರ್ (ಫೋಮ್/ಬಬಲ್ + ಸ್ಟ್ರೆಚ್ ಫಿಲ್ಮ್)\n• 6–10 ವಸ್ತುಗಳು: ${inr(pk.upTo10Single)} ಸಿಂಗಲ್-ಲೇಯರ್ · ${inr(pk.upTo10Multi)} ಮಲ್ಟಿ-ಲೇಯರ್\n• ಕಾರ್ಟನ್ ಬಾಕ್ಸ್ (${pk.cartonDimensions}): ${inr(pk.cartonBox)}/ಬಾಕ್ಸ್ ಹೆಚ್ಚುವರಿ\n• 10 ಕ್ಕೂ ಹೆಚ್ಚು ವಸ್ತುಗಳು ಅಥವಾ ಅತಿ ಭಾರ/ನಾಜೂಕು ವಸ್ತುಗಳಿಗೆ ಮ್ಯಾನ್ಯುವಲ್ ಕೊಟೇಶನ್ ನೀಡಲಾಗುತ್ತದೆ.`; } },
  unknown: { hi: () => `माफ़ कीजिए, इसका पक्का जवाब मेरे पास नहीं है। आप ${CONTACT.phone} पर कॉल करें या “Request a callback” दबाएं — हमारी टीम मदद करेगी।`,
             kn: () => `ಕ್ಷಮಿಸಿ, ಇದಕ್ಕೆ ನನ್ನ ಬಳಿ ಖಚಿತ ಉತ್ತರವಿಲ್ಲ. ${CONTACT.phone} ಗೆ ಕರೆ ಮಾಡಿ ಅಥವಾ “Request a callback” ಒತ್ತಿ — ನಮ್ಮ ತಂಡ ಸಹಾಯ ಮಾಡುತ್ತದೆ.` },
};
const NOTE = { hi: "(इस विषय का जवाब अभी अंग्रेज़ी में है:)", kn: "(ಈ ವಿಷಯದ ಉತ್ತರ ಸದ್ಯ ಇಂಗ್ಲಿಷ್‌ನಲ್ಲಿದೆ:)" };

/**
 * Rewrite an engine result in Hindi/Kannada. Intents with templates are translated;
 * dynamic answers the engine computed (exact parcel price, catalog prices, booking
 * details) are kept as they are — numbers stay exact.
 */
function localize(out, lang, ctx) {
  if (!out || !["hi", "kn"].includes(lang) || !out.reply) return out;
  const intents = out.intents || [];
  if (intents.some((i) => i.startsWith("refuse_"))) return out;
  const parts = [];
  let allTranslated = true;
  for (const id of intents) {
    const tpl = T[id] && T[id][lang];
    const txt = tpl ? tpl(ctx || {}) : null;
    if (txt) parts.push(txt); else allTranslated = false;
  }
  if (!parts.length) return Object.assign({}, out, { reply: NOTE[lang] + "\n" + out.reply, lang });
  if (!allTranslated) return Object.assign({}, out, { reply: parts.join("\n\n") + "\n\n" + NOTE[lang] + "\n" + out.reply, lang });
  return Object.assign({}, out, { reply: parts.join("\n\n"), lang });
}

module.exports = { detectLang, understand, localize, TEMPLATES: T };
