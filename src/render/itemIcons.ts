/**
 * Item icons drawn procedurally on canvas (no icon assets needed). Used by in-world flyers
 * (as textures) and the holographic inventory (as data URLs). Unknown items get a lettered chip.
 */
import * as THREE from 'three';

const SIZE = 64;
const canvases = new Map<string, HTMLCanvasElement>();
const textures = new Map<string, THREE.Texture>();
const urls = new Map<string, string>();

type Draw = (g: CanvasRenderingContext2D) => void;

function ingot(fill: string, edge: string): Draw {
  return (g) => {
    g.fillStyle = fill;
    g.strokeStyle = edge;
    g.lineWidth = 3;
    g.beginPath();
    g.moveTo(14, 42);
    g.lineTo(22, 22);
    g.lineTo(50, 22);
    g.lineTo(54, 42);
    g.closePath();
    g.fill();
    g.stroke();
  };
}

const DRAW: Record<string, Draw> = {
  scrap_plate: (g) => {
    g.fillStyle = '#9aa3ad';
    g.strokeStyle = '#e4ebf2';
    g.lineWidth = 3;
    g.beginPath();
    g.moveTo(12, 16);
    g.lineTo(50, 12);
    g.lineTo(54, 46);
    g.lineTo(18, 52);
    g.closePath();
    g.fill();
    g.stroke();
    g.fillStyle = '#4b535c';
    for (const [x, y] of [[18, 20], [46, 18], [48, 42], [22, 46]]) {
      g.beginPath();
      g.arc(x, y, 2.5, 0, Math.PI * 2);
      g.fill();
    }
  },
  gear: (g) => {
    g.fillStyle = '#c3cbd3';
    g.translate(32, 32);
    for (let i = 0; i < 8; i++) {
      g.rotate(Math.PI / 4);
      g.fillRect(-5, -26, 10, 12);
    }
    g.beginPath();
    g.arc(0, 0, 17, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#2a3038';
    g.beginPath();
    g.arc(0, 0, 7, 0, Math.PI * 2);
    g.fill();
  },
  wire: (g) => {
    g.strokeStyle = '#e8894a';
    g.lineWidth = 4;
    for (let i = 0; i < 4; i++) {
      g.beginPath();
      g.ellipse(32, 18 + i * 9, 18, 6, 0, 0, Math.PI * 2);
      g.stroke();
    }
  },
  circuit: (g) => {
    g.fillStyle = '#d9b44a';
    for (let i = 0; i < 4; i++) {
      g.fillRect(10, 18 + i * 9, 44, 3);
      g.fillRect(18 + i * 9, 10, 3, 44);
    }
    g.fillStyle = '#1f7a45';
    g.fillRect(16, 16, 32, 32);
    g.fillStyle = '#0c2e1c';
    g.fillRect(24, 24, 16, 16);
  },
  data_core: (g) => {
    const grad = g.createLinearGradient(32, 6, 32, 58);
    grad.addColorStop(0, '#d8ffff');
    grad.addColorStop(1, '#25b6e8');
    g.fillStyle = grad;
    g.strokeStyle = '#ffffff';
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(32, 6);
    g.lineTo(52, 30);
    g.lineTo(32, 58);
    g.lineTo(12, 30);
    g.closePath();
    g.fill();
    g.stroke();
  },
  iron: ingot('#8d939a', '#d0d6dc'),
  copper: ingot('#c96f3b', '#f2b48a'),
  gold: ingot('#e2b53c', '#fff0a8'),
  silicon: (g) => {
    g.fillStyle = '#6b5ca8';
    g.strokeStyle = '#c9bdf5';
    g.lineWidth = 3;
    g.beginPath();
    g.arc(32, 32, 20, 0, Math.PI * 2);
    g.fill();
    g.stroke();
    g.strokeStyle = 'rgba(255,255,255,0.35)';
    g.lineWidth = 1;
    for (let i = -16; i <= 16; i += 8) {
      g.beginPath();
      g.moveTo(14, 32 + i);
      g.lineTo(50, 32 + i);
      g.stroke();
    }
  },
  steel_plate: (g) => {
    const grad = g.createLinearGradient(10, 14, 54, 50);
    grad.addColorStop(0, '#dfe7ee');
    grad.addColorStop(1, '#7d8a96');
    g.fillStyle = grad;
    g.strokeStyle = '#f4fbff';
    g.lineWidth = 2.5;
    g.fillRect(10, 18, 44, 28);
    g.strokeRect(10, 18, 44, 28);
    // Brushed lines + a bevel stripe.
    g.strokeStyle = 'rgba(255,255,255,0.35)';
    g.lineWidth = 1;
    for (let y = 23; y < 44; y += 5) {
      g.beginPath();
      g.moveTo(13, y);
      g.lineTo(51, y);
      g.stroke();
    }
  },
  copper_coil: (g) => {
    g.fillStyle = '#4b3a2c';
    g.fillRect(28, 8, 8, 48);
    g.strokeStyle = '#f09a5c';
    g.lineWidth = 4;
    for (let i = 0; i < 6; i++) {
      g.beginPath();
      g.ellipse(32, 14 + i * 7, 15, 4.5, 0, 0, Math.PI * 2);
      g.stroke();
    }
  },
  processor: (g) => {
    g.fillStyle = '#c9a04a';
    for (let i = 0; i < 5; i++) {
      const p = 16 + i * 8;
      g.fillRect(p - 1.5, 6, 3, 52);
      g.fillRect(6, p - 1.5, 52, 3);
    }
    g.fillStyle = '#20262e';
    g.fillRect(14, 14, 36, 36);
    g.strokeStyle = '#7cf3ff';
    g.lineWidth = 2;
    g.strokeRect(14, 14, 36, 36);
    g.fillStyle = '#7cf3ff';
    g.fillRect(25, 25, 14, 14);
  },
  solar_cell: (g) => {
    g.fillStyle = '#1b3f8f';
    g.strokeStyle = '#a9c8ff';
    g.lineWidth = 2.5;
    g.beginPath();
    g.moveTo(16, 12);
    g.lineTo(54, 12);
    g.lineTo(48, 52);
    g.lineTo(10, 52);
    g.closePath();
    g.fill();
    g.stroke();
    g.strokeStyle = 'rgba(169,200,255,0.6)';
    g.lineWidth = 1.2;
    for (let i = 1; i < 4; i++) {
      const t = i / 4;
      g.beginPath();
      g.moveTo(16 + (10 - 16) * t, 12 + 40 * t);
      g.lineTo(54 + (48 - 54) * t, 12 + 40 * t);
      g.stroke();
      g.beginPath();
      g.moveTo(16 + 38 * t, 12);
      g.lineTo(10 + 38 * t, 52);
      g.stroke();
    }
  },
  alloy_frame: (g) => {
    g.strokeStyle = '#b7c4d6';
    g.lineWidth = 5;
    g.strokeRect(12, 12, 40, 40);
    g.lineWidth = 3;
    g.strokeStyle = '#8ad0ff';
    g.beginPath();
    g.moveTo(12, 12);
    g.lineTo(52, 52);
    g.moveTo(52, 12);
    g.lineTo(12, 52);
    g.stroke();
    g.fillStyle = '#e8f4ff';
    for (const [x, y] of [[12, 12], [52, 12], [52, 52], [12, 52]]) {
      g.beginPath();
      g.arc(x, y, 4, 0, Math.PI * 2);
      g.fill();
    }
  },
  fuel_cell: (g) => {
    g.fillStyle = '#3a2a1a';
    g.fillRect(26, 6, 12, 6);
    const grad = g.createLinearGradient(18, 12, 46, 12);
    grad.addColorStop(0, '#ff7a2a');
    grad.addColorStop(0.5, '#ffd27a');
    grad.addColorStop(1, '#e0561c');
    g.fillStyle = grad;
    g.strokeStyle = '#fff1c8';
    g.lineWidth = 2.5;
    g.beginPath();
    g.roundRect(18, 12, 28, 46, 6);
    g.fill();
    g.stroke();
    g.fillStyle = '#3a2a1a';
    g.beginPath();
    g.moveTo(34, 20);
    g.lineTo(26, 36);
    g.lineTo(32, 36);
    g.lineTo(29, 50);
    g.lineTo(39, 31);
    g.lineTo(33, 31);
    g.closePath();
    g.fill();
  },
};

/** Representative colour per item (particles, accents). */
export const ITEM_COLORS: Record<string, string> = {
  scrap_plate: '#b9c2cc',
  gear: '#d5dce3',
  wire: '#e8894a',
  circuit: '#3ad17a',
  data_core: '#6fe6ff',
  iron: '#a8aeb5',
  copper: '#e08a52',
  gold: '#ffd25a',
  silicon: '#a493f0',
  steel_plate: '#cfd9e3',
  copper_coil: '#f09a5c',
  processor: '#7cf3ff',
  solar_cell: '#5f8fff',
  alloy_frame: '#8ad0ff',
  fuel_cell: '#ffb347',
};

export function itemIconCanvas(item: string): HTMLCanvasElement {
  let c = canvases.get(item);
  if (c) return c;
  c = document.createElement('canvas');
  c.width = c.height = SIZE;
  const g = c.getContext('2d')!;
  const draw = DRAW[item];
  if (draw) draw(g);
  else {
    g.fillStyle = '#56606b';
    g.beginPath();
    g.arc(32, 32, 22, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#fff';
    g.font = 'bold 28px sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(item.charAt(0).toUpperCase(), 32, 34);
  }
  canvases.set(item, c);
  return c;
}

export function itemIconTexture(item: string): THREE.Texture {
  let t = textures.get(item);
  if (!t) {
    t = new THREE.CanvasTexture(itemIconCanvas(item));
    t.colorSpace = THREE.SRGBColorSpace;
    textures.set(item, t);
  }
  return t;
}

export function itemIconUrl(item: string): string {
  let u = urls.get(item);
  if (!u) {
    u = itemIconCanvas(item).toDataURL();
    urls.set(item, u);
  }
  return u;
}
