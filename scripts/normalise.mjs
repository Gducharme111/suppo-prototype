// Product type and cross-store match key, so the same product at different stores can be compared.

export const TYPES = [
  ['Accessories & apparel', /\b(shakers?|bottles?|belts?|straps?|gloves?|vests?|t ?shirts?|shirts?|hoodies?|tank tops?|apparel|clothing|towels?|gym bags?|duffel|backpacks?|wrist ?wraps?|sleeves?|scoops?|funnels?|containers?|leggings|tights|shorts|pants|pill ?box|jugs?|gift cards?|vouchers?)\b/],
  ['CBD & THC', /\b(cbd|thc|vapes?|hemp)\b/],
  ['Bars & snacks', /\b(bars?|cookies?|snacks?|peanut butter|spreads?|wafers?|brownies?|treats?|chips|crisps|rtd|ready to drink|gums?)\b/],
  ['Pre-workout', /\b(pre ?workouts?|pre|pump\w*|stim( free)?|nitric|nox|psychotic|bloodbath|bone crusher|napalm|c4|intra ?workout|hellfire|angel fire|flame|energy drinks?|caffeine|super star)\b/],
  ['Mass gainers', /\b(mass|gainers?|weight gain(er)?|carbs?|carb up|dextrin|maltodextrin|waxy maize|cyclic|serious size|pro gains|cream of rice|oats|vitargo)\b/],
  ['Creatine', /\b(creatine|crea(?!m)\w*)\b/],
  ['Protein', /\b(whey|proteins?|isolate|casein|nitro ?tech|iso|hydrolysed|hydrolyzed|plant protein|beef protein|egg protein|vegan shake|meal replacement|shakes?)\b/],
  ['Collagen & joints', /\b(collagen|joints?|glucosamine|hinge|msm|chondroitin)\b/],
  ['Test & hormone support', /\b(testo\w*|test|vasotest|trt|andro\w*|tribulus|dhea|test booster|estrogen|dim|hormones?|pro ?hormones?|libido|1mq|tongkat|fadogia|ostarine|lgd|anabolicum|epistane|sarms?|rad ?140|mk ?677|turkesterone|ecdysterone)\b/],
  ['Fat burners', /\b(burn\w*|fat|shred\w*|lean|cla|carnitine|cut\w*|thermo\w*|slim\w*|garcinia|keto|diet|appetite|metaboli\w*|lipo\w*|tummy|toner|cardilean|berberine|ampk|detox)\b/],
  ['Hydration & electrolytes', /\b(electrolytes?|electro\w*|hydra\w*|hydro\w*|salts?|isotonic|water enhancer|enhancer|water drops?|cramp\w*)\b/],
  ['Amino acids', /\b(bcaas?|eaas?|amino\w*|glutamine|hmb|taurine|citrulline|beta ?alanine|arginine|leucine)\b/],
  ['Vitamins & health', /\b(vitamins?|multi\w*|omega|fish oil|krill|magnesium|zinc|ashwagandha|probiotics?|greens|immun\w*|minerals?|calcium|iron|melatonin|sleep|lion'?s mane|ginseng|turmeric|curcumin|flax|lysine|health|wellness|d3|b12|biotin|nootropics?|focus|liver|cod liver|coq10|ginkgo|moringa|beauty|potassium|primrose|inositol|resveratrol|nad|methylene blue|red yeast|ester c|hair|skin|nails|superfood|kiddies|flaxseed|selenium|chromium|glutathione)\b/],
];

export function productType(name, cat) {
  const n = ` ${String(name).toLowerCase().replace(/-/g, ' ')} `, c = ` ${String(cat).toLowerCase().replace(/-/g, ' ')} `;
  for (const [t, re] of TYPES) if (re.test(n)) return t;
  for (const [t, re] of TYPES) if (re.test(c)) return t;
  return 'Other';
}

const FLAVOURS = /\b(chocolate|choc|vanilla|strawberry|banana|cookies?|cream|caramel|salted|mint|mocha|coffee|cappuccino|latte|peanut|butter|hazelnut|nut|berry|berries|blueberry|raspberry|cherry|grape|apple|orange|lemon|lemonade|lime|mango|pineapple|pina colada|watermelon|melon|peach|tropical|fruit|punch|cola|creme soda|cream soda|bubblegum|candy|sour|cranberry|passion|kiwi|guava|litchi|lychee|coconut|cinnamon|unflavoured|unflavored|neutral|natural|ice|iced|frost|rainbow|fudge|brownie|biscuit|cake|birthday|honey|smores|marshmallow|toffee|dulce|horchata|grapefruit|energy)\b/g;
const STOP = new Set(['the', 'and', 'with', 'by', 'of', 'for', 'in', 'a', 'powder', 'supplement', 'supplements', 'nutrition', 'sa', 'new', 'formula', 'flavour', 'flavor', 'flavours', 'flavors', 'serving', 'servings', 'serves', 'tub', 'bag', 'pack', 'x']);

// size → canonical token (grams, ml or count); "4lb" and "1.8kg" both become "1800g"
function sizeToken(s) {
  const m = s.match(/(\d+(?:[.,]\d+)?)\s*(kg|g|gr|lbs?|ml|l|litres?|caps(?:ules)?|tabs|tablets|softgels|servings|serves|sachets|packs|bars|sticks)\b/);
  if (!m) return '';
  const v = parseFloat(m[1].replace(',', '.')), u = m[2];
  let g = null;
  if (u === 'kg') g = v * 1000; else if (u === 'g' || u === 'gr') g = v; else if (u.startsWith('lb')) g = v * 453.6;
  if (g != null) return (g >= 1000 ? Math.round(g / 100) * 100 : Math.round(g / 10) * 10) + 'g';
  if (u === 'ml') return Math.round(v) + 'ml';
  if (u === 'l' || u.startsWith('litre')) return Math.round(v * 1000) + 'ml';
  return Math.round(v) + (u.startsWith('serv') ? 'sv' : 'ct');
}

export function matchKey(name) {
  let s = String(name).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[’']/g, '');
  const size = sizeToken(s);
  s = s.replace(/\s[–—-]\s.*$/, m => FLAVOURS.test(m) ? '' : m);  // trailing "– White Chocolate"
  FLAVOURS.lastIndex = 0;
  s = s.replace(/(\d+(?:[.,]\d+)?)\s*(kg|g|gr|lbs?|ml|l|litres?|caps(?:ules)?|tabs|tablets|softgels|servings|serves|sachets|packs|bars|sticks)\b/g, ' ')
       .replace(FLAVOURS, ' ').replace(/[^a-z0-9]+/g, ' ');
  const toks = [...new Set(s.split(' ').filter(t => t && !STOP.has(t) && !/^\d+$/.test(t)))].sort();
  return toks.join(' ') + (size ? '|' + size : '');
}
