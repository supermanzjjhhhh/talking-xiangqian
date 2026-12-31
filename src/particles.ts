// Lightweight stage particle effects: lucky square-hole coins, milk tea cups, tap bursts, golden bokeh

export function initAmbientBokeh(container: HTMLElement, count = 14): void {
  container.innerHTML = "";
  for (let i = 0; i < count; i++) {
    const dot = document.createElement("span");
    dot.className = "bokeh-dot";
    const size = 4 + Math.random() * 8;
    dot.style.width = `${size.toFixed(1)}px`;
    dot.style.height = `${size.toFixed(1)}px`;
    dot.style.left = `${(Math.random() * 100).toFixed(1)}%`;
    dot.style.top = `${(Math.random() * 90).toFixed(1)}%`;
    dot.style.animationDuration = `${(5 + Math.random() * 6).toFixed(2)}s`;
    dot.style.animationDelay = `${(-Math.random() * 8).toFixed(2)}s`;
    dot.style.opacity = `${(0.18 + Math.random() * 0.35).toFixed(2)}`;
    container.appendChild(dot);
  }
}

export const MAX_ACTIVE_PARTICLES = 48;
export const MAX_SEASONAL_BURST_ELEMENTS = 30;

function appendBoundedParticle(layer: HTMLElement, node: HTMLElement, lifetimeMs: number): void {
  while (layer.childElementCount >= MAX_ACTIVE_PARTICLES && layer.firstElementChild) {
    layer.firstElementChild.remove();
  }
  layer.appendChild(node);
  window.setTimeout(() => node.remove(), lifetimeMs);
}

const FIREWORK_COLORS = ["#f5c542", "#fb7185", "#fde047", "#ff6b4a", "#fff3c4", "#f97316"];

/**
 * 轻量跨年烟花粒子特效，单次触发元素数不超过 30 个并自动销毁。
 */
export function spawnFireworkBurst(layer: HTMLElement, count = 24): void {
  const actualCount = Math.min(
    Math.max(0, Math.floor(count)),
    MAX_SEASONAL_BURST_ELEMENTS,
    MAX_ACTIVE_PARTICLES,
  );
  if (actualCount === 0) return;

  const centers = [
    { x: 28 + Math.random() * 16, y: 22 + Math.random() * 16 },
    { x: 56 + Math.random() * 18, y: 18 + Math.random() * 18 },
  ];

  for (let i = 0; i < actualCount; i++) {
    const center = centers[i % centers.length];
    const localIdx = Math.floor(i / centers.length);
    const perCenter = Math.max(1, Math.ceil(actualCount / centers.length));
    const angle = (Math.PI * 2 * localIdx) / perCenter + (Math.random() - 0.5) * 0.25;
    const dist = 48 + Math.random() * 72;
    const delay = (i % centers.length) * 0.16 + Math.random() * 0.08;
    const duration = 0.85 + Math.random() * 0.45;
    const color = FIREWORK_COLORS[i % FIREWORK_COLORS.length];

    const spark = document.createElement("span");
    spark.className = "fx-firework";
    spark.style.left = `${center.x.toFixed(1)}%`;
    spark.style.top = `${center.y.toFixed(1)}%`;
    spark.style.background = color;
    spark.style.animationDelay = `${delay.toFixed(2)}s`;
    spark.style.animationDuration = `${duration.toFixed(2)}s`;
    spark.style.setProperty("--fw-dx", `${(Math.cos(angle) * dist).toFixed(1)}px`);
    spark.style.setProperty("--fw-dy", `${(Math.sin(angle) * dist).toFixed(1)}px`);

    appendBoundedParticle(layer, spark, (delay + duration) * 1000 + 180);
  }
}

/**
 * 轻量春节红包雨粒子特效，单次触发元素数不超过 30 个并自动销毁。
 */
export function spawnRedPacketRain(layer: HTMLElement, count = 18): void {
  const actualCount = Math.min(
    Math.max(0, Math.floor(count)),
    MAX_SEASONAL_BURST_ELEMENTS,
    MAX_ACTIVE_PARTICLES,
  );
  for (let i = 0; i < actualCount; i++) {
    const packet = document.createElement("span");
    packet.className = "fx-redpacket";
    const width = 28 + Math.random() * 12;
    const height = width * 1.28;
    const x = 6 + Math.random() * 88;
    const delay = Math.random() * 0.52;
    const duration = 1.6 + Math.random() * 0.9;
    const tilt = (Math.random() - 0.5) * 34;

    packet.style.width = `${width.toFixed(0)}px`;
    packet.style.height = `${height.toFixed(0)}px`;
    packet.style.left = `${x.toFixed(1)}%`;
    packet.style.animationDelay = `${delay.toFixed(2)}s`;
    packet.style.animationDuration = `${duration.toFixed(2)}s`;
    packet.style.setProperty("--tilt", `${tilt.toFixed(0)}deg`);
    packet.innerHTML = `<svg viewBox="0 0 36 46" aria-hidden="true">
      <rect x="2" y="2" width="32" height="42" rx="5" fill="#d92626" stroke="#f5c542" stroke-width="2"/>
      <path d="M2 14 Q18 24 34 14" fill="none" stroke="#f5c542" stroke-width="1.8"/>
      <circle cx="18" cy="19" r="6" fill="#f5c542"/>
      <rect x="15.5" y="16.5" width="5" height="5" rx="0.8" fill="#c92e1e"/>
    </svg>`;

    appendBoundedParticle(layer, packet, (delay + duration) * 1000 + 200);
  }
}

export function spawnCoinRain(layer: HTMLElement, count = 26): void {
  const actualCount = Math.min(Math.max(0, Math.floor(count)), MAX_ACTIVE_PARTICLES);
  for (let i = 0; i < actualCount; i++) {
    const coin = document.createElement("span");
    coin.className = "fx-coin";
    const size = 24 + Math.random() * 18;
    const x = 4 + Math.random() * 92;
    const delay = Math.random() * 0.55;
    const duration = 1.45 + Math.random() * 0.95;
    const spin = (Math.random() > 0.5 ? 1 : -1) * (360 + Math.random() * 480);

    coin.style.width = `${size.toFixed(0)}px`;
    coin.style.height = `${size.toFixed(0)}px`;
    coin.style.left = `${x.toFixed(1)}%`;
    coin.style.animationDelay = `${delay.toFixed(2)}s`;
    coin.style.animationDuration = `${duration.toFixed(2)}s`;
    coin.style.setProperty("--spin", `${spin.toFixed(0)}deg`);
    coin.innerHTML = `<svg viewBox="0 0 40 40" aria-hidden="true">
      <circle cx="20" cy="20" r="18" fill="#f5c542" stroke="#c88d17" stroke-width="2.5"/>
      <circle cx="20" cy="20" r="14" fill="none" stroke="#ffe58a" stroke-width="1.4" opacity="0.8"/>
      <rect x="14.5" y="14.5" width="11" height="11" rx="1.2" fill="#c92e1e" stroke="#9e6d0d" stroke-width="1.5"/>
    </svg>`;

    appendBoundedParticle(layer, coin, (delay + duration) * 1000 + 180);
  }
}

export function spawnMilkTeaRain(layer: HTMLElement, count = 12): void {
  const actualCount = Math.min(Math.max(0, Math.floor(count)), MAX_ACTIVE_PARTICLES);
  for (let i = 0; i < actualCount; i++) {
    const item = document.createElement("span");
    item.className = "fx-milktea";
    const x = 8 + Math.random() * 84;
    const delay = Math.random() * 0.48;
    const duration = 1.85 + Math.random() * 0.85;
    const drift = (Math.random() - 0.5) * 60;

    item.style.left = `${x.toFixed(1)}%`;
    item.style.animationDelay = `${delay.toFixed(2)}s`;
    item.style.animationDuration = `${duration.toFixed(2)}s`;
    item.style.setProperty("--drift", `${drift.toFixed(0)}px`);

    const isTransfer = i % 3 === 0;
    if (isTransfer) {
      item.innerHTML = `<span class="fx-transfer-pill">￥20.00</span>`;
    } else {
      item.innerHTML = `<svg viewBox="0 0 48 56" width="38" height="44" aria-hidden="true">
        <path d="M26 2L31 12" stroke="#8f5a38" stroke-width="3.2" stroke-linecap="round"/>
        <path d="M12 15H36L33 49C32.8 51.2 31 53 28.8 53H19.2C17 53 15.2 51.2 15 49L12 15Z" fill="#f7e3c3" stroke="#8f5a38" stroke-width="2"/>
        <path d="M13 24H35L33 49C32.8 51 31 52.5 28.8 52.5H19.2C17 52.5 15.2 51 15 49L13 24Z" fill="#d9a06a"/>
        <path d="M10 15C10 12.2 12.2 10 15 10H33C35.8 10 38 12.2 38 15H10Z" fill="#fff8ef" stroke="#8f5a38" stroke-width="2"/>
        <circle cx="19" cy="46" r="2.6" fill="#442718"/>
        <circle cx="25" cy="47.5" r="2.8" fill="#442718"/>
        <circle cx="30" cy="45" r="2.4" fill="#442718"/>
        <circle cx="22" cy="41.5" r="2.3" fill="#442718"/>
        <circle cx="28" cy="40.5" r="2.1" fill="#442718"/>
      </svg>`;
    }

    appendBoundedParticle(layer, item, (delay + duration) * 1000 + 220);
  }
}

export function spawnTapBurst(
  layer: HTMLElement,
  clientX: number,
  clientY: number,
  accent: string,
): void {
  const rect = layer.getBoundingClientRect();
  const x = clientX - rect.left;
  const y = clientY - rect.top;

  const ripple = document.createElement("span");
  ripple.className = "fx-ripple";
  ripple.style.left = `${x}px`;
  ripple.style.top = `${y}px`;
  ripple.style.borderColor = accent;
  appendBoundedParticle(layer, ripple, 520);

  for (let i = 0; i < 6; i++) {
    const spark = document.createElement("span");
    spark.className = "fx-spark";
    const angle = (Math.PI * 2 * i) / 6 + Math.random() * 0.4;
    const dist = 26 + Math.random() * 24;
    spark.style.left = `${x}px`;
    spark.style.top = `${y}px`;
    spark.style.background = accent;
    spark.style.setProperty("--dx", `${(Math.cos(angle) * dist).toFixed(1)}px`);
    spark.style.setProperty("--dy", `${(Math.sin(angle) * dist).toFixed(1)}px`);
    appendBoundedParticle(layer, spark, 480);
  }
}

export const MAX_FLOATING_MEME_NODES = 18;

export type MemeTone = "danger" | "fortune" | "milktea" | "neutral" | "rage";

export interface FloatingMemeOptions {
  comboCount?: number;
  tone?: MemeTone;
  isRage?: boolean;
}

export function spawnFloatingMemeText(
  layer: HTMLElement,
  clientX: number,
  clientY: number,
  text: string,
  options: FloatingMemeOptions = {},
): HTMLSpanElement {
  const existing = layer.querySelectorAll(".fx-meme-text");
  const overflow = existing.length - MAX_FLOATING_MEME_NODES + 1;
  for (let i = 0; i < overflow; i++) {
    existing[i]?.remove();
  }

  const rect = layer.getBoundingClientRect();
  let x = clientX - rect.left;
  let y = clientY - rect.top;
  if (rect.width > 96) {
    x = Math.max(52, Math.min(rect.width - 52, x));
  }
  if (rect.height > 100) {
    y = Math.max(64, Math.min(rect.height - 44, y));
  }

  const comboCount = options.comboCount ?? 1;
  const isRage = Boolean(options.isRage);
  const tone: MemeTone = isRage ? "rage" : (options.tone ?? "neutral");

  const node = document.createElement("span");
  node.className = `fx-meme-text tone-${tone}`;
  if (comboCount >= 3) {
    node.classList.add("is-combo-boost");
  }
  if (isRage) {
    node.classList.add("is-rage");
  }
  node.dataset.combo = String(comboCount);

  const label = comboCount >= 3 ? `${text} x${comboCount}` : text;
  node.textContent = label;

  const driftX = (Math.random() - 0.5) * 28;
  node.style.left = `${x.toFixed(1)}px`;
  node.style.top = `${y.toFixed(1)}px`;
  node.style.setProperty("--meme-dx", `${driftX.toFixed(1)}px`);

  while (layer.childElementCount >= MAX_ACTIVE_PARTICLES && layer.firstElementChild) {
    layer.firstElementChild.remove();
  }
  layer.appendChild(node);
  const ttlMs = isRage ? 1350 : 1020;
  window.setTimeout(() => node.remove(), ttlMs);
  return node;
}

export function clearFloatingMemeTexts(layer: HTMLElement): void {
  layer.querySelectorAll(".fx-meme-text").forEach((el) => el.remove());
}
