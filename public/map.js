// One SVG unit represents roughly four metres in the local demo coordinate system.
// The streets are illustrated. Only confirmed locations move the courier.
const pickup = [265, 381];
const home = [679, 163];
const inbound = "M208 203 L231 288 Q234 297 243 295 L266 289 Q279 286 282 299 L296 352 Q301 372 281 377 L265 381";
const outbound = "M265 381 L401 345 Q420 340 415 321 L399 262 Q394 244 413 239 L544 204 Q560 200 573 184 L599 152 Q606 144 617 147 L679 163";
const map = document.querySelector("#map");
const zoomIn = document.querySelector("#zoomIn");
const zoomOut = document.querySelector("#zoomOut");

// Repeating street blocks and hand-drawn landmarks keep the demo self-contained.
const blocks = `
  <pattern id="blocks" width="144" height="112" patternUnits="userSpaceOnUse" patternTransform="rotate(-15)">
    <rect width="144" height="112" fill="#fffefa"/>
    <g fill="#edece5">
      <rect width="102" height="48" rx="5"/>
      <rect y="56" width="66" height="48" rx="5"/>
      <rect x="74" y="56" width="28" height="48" rx="5"/>
      <rect x="110" width="26" height="104" rx="5"/>
    </g>
    <path fill="#e3e2db" opacity=".76" d="M7 6h17v8H14v8H7zM32 5h15v15H32zM52 5h29v12H52zM89 6h8v35H81V28h8zM6 30h16v12H6zM29 26h38v16H29zM7 62h12v18H7zM27 72h15v26H27zM47 61h14v37H47zM80 62h12v15H80zM80 81h16v15H80zM115 9h15v24h-15zM115 47h15v14h-15zM115 82h15v14h-15z"/>
  </pattern>
  <pattern id="east" width="156" height="109" patternUnits="userSpaceOnUse" patternTransform="rotate(15)">
    <rect width="156" height="109" fill="#fffefa"/>
    <g fill="#edece5">
      <rect width="48" height="101" rx="5"/>
      <rect x="56" width="91" height="46" rx="5"/>
      <rect x="56" y="54" width="42" height="47" rx="5"/>
      <rect x="106" y="54" width="41" height="47" rx="5"/>
    </g>
    <path fill="#e2e1d9" opacity=".7" d="M8 12h30v18H8zM8 37h12v12H8zM26 36h16v37H26zM8 66h12v28H8zM62 8h28v30H62zM100 12h38v12h-20v14h-18zM62 66h28v30H62zM117 61h24v32h-24z"/>
  </pattern>
  <g id="tree">
    <ellipse cy="4" rx="9" ry="8" fill="#93c695"/>
    <circle r="8.5" fill="#a4d69d"/>
    <circle cx="-2" cy="-2" r="5.4" fill="#afdca8"/>
  </g>`;

const parks = [
  ["M-15 20L242 -44 260 29Q265 49 249 66L210 118 11 172Z", [[90,96],[110,85],[162,68],[182,79],[191,56],[201,95],[236,29],[234,47],[165,103],[64,120]]],
  ["M435 251L538 224Q551 221 554 235L570 313Q573 327 560 330L467 353Q455 356 451 342L427 265Q424 254 435 251", [[444,266],[464,260],[455,284],[535,244],[546,265],[521,277],[492,325],[472,335],[549,307]]],
  ["M40 342Q37 330 49 326L141 302Q154 298 158 312L201 471 49 517Z", [[82,363],[96,378],[138,330],[119,331],[102,415],[174,457],[155,465],[156,427],[167,412],[63,454],[71,421]]],
  ["M688 0 835 -15 898 112Q898 122 886 120L744 82Q738 81 733 73Z", [[748,44],[763,60],[783,44],[800,30],[814,78],[842,89],[828,69],[819,41]]],
  ["M407 522L501 497Q512 494 516 505L541 595 418 595Z", [[440,551],[461,531],[491,517],[506,543]]],
  ["M721 296Q728 277 746 277L910 319 950 589 614 591Q587 476 640 422T721 296", [[718,357],[724,325],[750,305],[773,312],[796,320],[680,458],[643,482],[636,507],[659,493],[664,520],[704,409]]]
];
const roads = [
  "M-10 454L401 345 Q420 340 415 321 L314 -55",
  "M-10 352L544 204 Q560 200 573 184 L797 -90",
  "M609 145L975 242M674 173L760 -166",
  "M99 -55L153 156 Q159 178 182 171 L529 78 Q579 66 593 11L619 -90",
  "M196 650L49 110M-10 207L574 53",
  "M153 0L231 288 Q234 297 243 295 L266 289 Q279 286 282 299 L362 594",
  "M-50 491L283 377M391 241L150 306",
  "M516 -55L631 374M735 70L951 128",
  "M-60 570L99 527 530 414 Q610 395 670 303 L749 178 Q786 118 916 153",
  "M-40 105L77 343 190 647M490 -50L587 314 Q597 352 557 365L-20 519",
  "M439 579L399 432M415 333L484 594M490 425L568 402 Q620 386 679 401L949 475",
  "M704 74L822 318M764 184L724 341M855 219L920 367",
  inbound, outbound
];
const street = (x,y,angle,label) => `<text transform="translate(${x} ${y}) rotate(${angle})" letter-spacing="1" font-size="11" font-weight="600" fill="#9c9e96" text-anchor="middle">${label}</text>`;
const city = `
  <rect width="900" height="560" fill="url(#blocks)"/>
  <path d="M714 0 525 241 608 435 943 589 943 -1Z" fill="url(#east)"/>
  ${parks.map(([area]) => `<path d="${area}" fill="#cce8c4" stroke="#fffefa" stroke-width="7"/>`).join("")}
  <path d="M420 262L560 298M438 359L545 234M62 322L183 412M0 477L178 358M1 96L170 68 223 31M702 30L861 109M506 550L465 500" fill="none" stroke="#f0f6de" stroke-width="5"/>
  <path d="M950 313C898 394 808 274 750 349S738 436 699 468 659 526 677 591L957 592Z" fill="#b1dbec" stroke="#e6f2de" stroke-width="7"/>
  <path d="M861 351Q783 309 754 371M703 525Q692 500 744 463M835 497Q766 491 784 550" fill="none" stroke="#cae8f5" stroke-width="3" stroke-linecap="round"/>
  ${parks.flatMap(([,trees]) => trees.map(([x,y],i) => `<use href="#tree" transform="translate(${x} ${y}) scale(${i%3 === 0 ? 1.16 : .85})"/>`)).join("")}
  <g fill="none" stroke="#fffefa">
    ${roads.map((d,i) => `<path d="${d}" stroke-width="${i===8||i===2 ? 23 : 16}"/>`).join("")}
  </g>
  <g stroke="#edebe3" stroke-width="2" fill="none"><path d="${roads[8]}"/><path d="${roads[2]}"/></g>
  ${street(293,145,-15,"RESIDENCY ROAD")}
  ${street(312,474,-15,"RICHMOND ROAD")}
  ${street(607,302,75,"MAIN ROAD")}
  ${street(789,201,15,"12TH CROSS")}
  <g fill="#939991" font-size="15" text-anchor="middle" font-weight="600" letter-spacing="3.2">
    <text x="464" y="71">ASHOK NAGAR</text>
    <text x="520" y="467">RICHMOND TOWN</text>
  </g>`;

// The scooter is drawn relative to the contact point between its wheels and the road.
const scooter = `
  <ellipse cy="0" rx="47" ry="9" fill="#15190e" opacity=".14"/>
  <g stroke="#212423" stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5">
    <g fill="#252b2c" stroke="#fefdf7" stroke-width="3">
      <circle cx="-25" cy="-10" r="12"/><circle cx="29" cy="-10" r="12"/>
    </g>
    <g fill="#abb0ab"><circle cx="-25" cy="-10" r="5"/><circle cx="29" cy="-10" r="5"/></g>
    <path d="M26 -11 21 -31 16 -38 23 -41 32 -12Z" fill="#a1a8a6"/>
    <path d="M18 -15Q22 -25 34 -21Q42 -19 42 -12Q33 -18 18 -15" fill="#f43c26"/>
    <path d="M-37 -15Q-38 -31 -24 -33H-8Q-1 -29 0 -19L14 -18Q22 -28 16 -42L23 -43Q31 -32 25 -24L17 -10H-6L-13 -15Z" fill="#f03726"/>
    <path d="M-28 -24H-16" stroke="#fff6e8" stroke-width="3"/>
    <path d="M-27 -34H-3" stroke-width="6"/>
    <rect x="-44" y="-59" width="28" height="26" rx="4" fill="#eb3927"/>
    <path d="M-43 -54H-18"/>
    <path d="M-35 -47Q-30 -51 -25 -47C-22 -38 -37 -38 -35 -47" stroke="none" fill="#fffcef"/>
    <path d="M-33 -50 -27 -49M-30 -48 -31 -52" stroke="#fffcef" stroke-width="1.8"/>
    <path d="M-11 -41Q-15 -28 -6 -27L4 -28 5 -19 11 -19Q14 -35 10 -36L2 -40Z" fill="#364047"/>
    <path d="M5 -22Q16 -20 16 -17H4Z" fill="#fffef5"/>
    <path d="M-7 -65Q-16 -59 -12 -40L4 -38 6 -55 2 -63" fill="#f9422b"/>
    <path d="M20 -43 25 -48 32 -49 32 -42Z" fill="#fff2bf"/>
    <path d="M0 -54 9 -43 20 -44" fill="none" stroke-width="9"/>
    <path d="M0 -54 9 -43 19 -44" fill="none" stroke="#fa5138" stroke-width="5"/>
    <circle cx="20" cy="-44" r="3" fill="#e59e6d"/>
    <path d="M-2 -72 11 -73 14 -64 11 -63Q9 -55 -2 -61Z" fill="#edaf7d"/>
    <path d="M-9 -61Q-19 -77 -4 -83Q10 -87 15 -73L3 -72 1 -62Z" fill="#f33724"/>
    <path d="M-8 -73 Q-7 -78 -2 -78" fill="none" stroke="#fff1dc"/>
    <path d="M7 -73H18"/>
    <circle cx="9" cy="-68" r="1.4" stroke="none" fill="#222"/>
  </g>`;

function marker([x,y], label, fill, icon) {
  return `<g transform="translate(${x} ${y})" class="landmark">
    <ellipse rx="15" ry="5" fill="#2f352c" opacity=".17"/>
    <g filter="url(#shadow)">
      <path d="M0 0C-10 -14 -26 -23 -26 -39A26 26 0 1 1 26 -39C26 -23 10 -14 0 0Z" fill="${fill}" stroke="white" stroke-width="3"/>
      <g stroke="white" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round" fill="none" transform="translate(0 -40)">${icon}</g>
      <rect x="-53" y="12" width="106" height="33" rx="10" fill="white"/>
      <text text-anchor="middle" y="34" font-weight="650" font-size="16" fill="#202421">${label}</text>
    </g>
  </g>`;
}

map.innerHTML = `
  <defs>${blocks}
    <filter id="shadow" x="-40%" y="-40%" width="180%" height="180%">
      <feDropShadow dx="0" dy="3" stdDeviation="4" flood-color="#403c24" flood-opacity=".21"/>
    </filter>
  </defs>
  ${city}
  <g fill="none" stroke-linecap="round" stroke-linejoin="round">
    <path d="${outbound}" stroke="#fff" stroke-width="15"/>
    <path id="inbound" d="${inbound}" stroke="#393f3e" stroke-width="5" stroke-dasharray="5 10"/>
    <path id="outbound" d="${outbound}" stroke="#f0442e" stroke-width="8"/>
    <path id="travelled" d="${outbound}" stroke="#cfcdc5" stroke-width="8" pathLength="1" stroke-dasharray="0 1"/>
  </g>
  ${marker(pickup,"Restaurant","#ee3925",'<path d="M-10 0V10H10V0M-12 -1L-9 -10H9L12 -1Q8 5 4 -1Q0 5 -4 -1Q-8 5 -12 -1ZM-1 10V5H4V10"/>')}
  ${marker(home,"Drop-off","#222827",'<path d="M-12 -1 0 -11 12 -1M-9 -3V10H-3V3H3V10H9V-3"/>')}
  <g id="courier">${scooter}</g>`;

const legIn = map.querySelector("#inbound");
const legOut = map.querySelector("#outbound");
const travelled = map.querySelector("#travelled");
const courier = map.querySelector("#courier");
const origin = { lat: 12.9716, lng: 77.5946 };
const latitudeUnit = 4 / 111320;
const longitudeUnit = latitudeUnit / Math.cos(origin.lat * Math.PI / 180);
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
let zoom = 1;
let position = {x:208,y:203};
let frame;

export function setOrigin(near) {
  Object.assign(origin, near);
}
export function routeLocation(progress, headingHome) {
  const leg = headingHome ? legOut : legIn;
  const point = leg.getPointAtLength(leg.getTotalLength() * progress);
  return {
    lat: origin.lat + (pickup[1] - point.y) * latitudeUnit,
    lng: origin.lng + (point.x - pickup[0]) * longitudeUnit
  };
}

function reframe() {
  const ratio = map.clientWidth / map.clientHeight;
  const width = Math.min(ratio * 560, 900) / zoom;
  const height = width / ratio;
  const left = clamp(zoom === 1 ? 450 : position.x, width / 2, 900 - width / 2) - width / 2;
  const top = clamp(zoom === 1 ? 280 : position.y, height / 2, 560 - height / 2) - height / 2;
  map.setAttribute("viewBox", [left, top, width, height].join(" "));
  zoomIn.disabled = zoom >= 2;
  zoomOut.disabled = zoom <= 1;
}

function drawRider() {
  const pinDistance = Math.min(...[pickup, home].map(([x,y]) => Math.hypot(x - position.x, y - position.y)));
  const shift = -62 * clamp(1 - pinDistance / 100, 0, 1);
  courier.setAttribute("transform", `translate(${position.x + shift} ${position.y})`);
  if (zoom > 1) reframe();
}

export function moveRider(point, status) {
  const dest = point ? {
    x: pickup[0] + (point.lng - origin.lng) / longitudeUnit,
    y: pickup[1] - (point.lat - origin.lat) / latitudeUnit
  } : {x:208,y:203};
  const enRoute = status === "PICKED_UP" || status === "DELIVERED";
  legIn.style.visibility = enRoute ? "hidden" : "visible";
  const length = legOut.getTotalLength();
  let fraction = 0;
  if (enRoute) {
    let closest = Infinity;
    for (let i = 0; i <= 100; i++) {
      const p = legOut.getPointAtLength(length * i / 100);
      const d = Math.hypot(p.x - dest.x, p.y - dest.y);
      if (d < closest) { closest = d; fraction = i / 100; }
    }
  }
  travelled.setAttribute("stroke-dasharray", `${fraction} 1`);
  cancelAnimationFrame(frame);
  const start = performance.now();
  const prev = position;
  function animate(time) {
    const t = !point || matchMedia("(prefers-reduced-motion: reduce)").matches ? 1 : clamp((time - start) / 680, 0, 1);
    position = {x: prev.x + (dest.x - prev.x) * t, y: prev.y + (dest.y - prev.y) * t};
    drawRider();
    if (t < 1) frame = requestAnimationFrame(animate);
  }
  animate(start);
}

zoomIn.onclick = () => { zoom += .5; reframe(); };
zoomOut.onclick = () => { zoom -= .5; reframe(); };
new ResizeObserver(reframe).observe(map);
drawRider();
