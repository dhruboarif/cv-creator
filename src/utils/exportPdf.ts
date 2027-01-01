import html2canvas from 'html2canvas';
import { jsPDF } from 'jspdf';
import type { TemplateConfig } from '../types';

function drawRoundedRectPath(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    r: number
) {
    const radius = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.lineTo(x + w - radius, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
    ctx.lineTo(x + w, y + h - radius);
    ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
    ctx.lineTo(x + radius, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
    ctx.lineTo(x, y + radius);
    ctx.quadraticCurveTo(x, y, x + radius, y);
    ctx.closePath();
}

interface PhotoSnapshot {
    img: HTMLImageElement;
    innerW: number;
    innerH: number;
    innerRadius: number;
    posX: number;
    posY: number;
    zoom: number;
    rotation: number;
    bgColor: string;
    fit: 'contain' | 'cover';
}

function collectPhotoSnapshots(rootEl: HTMLElement): Map<string, PhotoSnapshot> {
    const snapshots = new Map<string, PhotoSnapshot>();
    const frames = rootEl.querySelectorAll<HTMLElement>('[data-cv-photo-frame="true"]');

    frames.forEach((frame, idx) => {
        const key = `cv-photo-snap-${idx}`;
        frame.setAttribute('data-cv-photo-key', key);

        const img = frame.querySelector('img');
        if (!img || !img.complete || img.naturalWidth === 0 || img.naturalHeight === 0) {
            return;
        }

        const innerW = parseFloat(frame.getAttribute('data-inner-w') || '') || frame.clientWidth;
        const innerH = parseFloat(frame.getAttribute('data-inner-h') || '') || frame.clientHeight;
        const innerRadius = parseFloat(frame.getAttribute('data-inner-radius') || '0') || 0;
        const posX = parseFloat(frame.getAttribute('data-pos-x') || '0') || 0;
        const posY = parseFloat(frame.getAttribute('data-pos-y') || '0') || 0;
        const zoom = parseFloat(frame.getAttribute('data-zoom') || '1') || 1;
        const rotation = parseFloat(frame.getAttribute('data-rotation') || '0') || 0;
        const bgColor = frame.getAttribute('data-bg') || 'transparent';
        const fit = frame.getAttribute('data-fit') === 'cover' ? 'cover' : 'contain';

        snapshots.set(key, {
            img,
            innerW,
            innerH,
            innerRadius,
            posX,
            posY,
            zoom,
            rotation,
            bgColor,
            fit,
        });
    });

    return snapshots;
}

function collectGenericObjectFitSnapshots(rootEl: HTMLElement): Map<string, PhotoSnapshot> {
    const snapshots = new Map<string, PhotoSnapshot>();
    const imgs = rootEl.querySelectorAll<HTMLImageElement>('img');

    imgs.forEach((img, idx) => {
        if (img.closest('[data-cv-photo-frame="true"]')) return;
        if (!img.complete || img.naturalWidth === 0 || img.naturalHeight === 0) return;

        const computed = window.getComputedStyle(img);
        const fit = computed.objectFit;
        if (fit !== 'cover' && fit !== 'contain') return;

        const rect = img.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;

        const key = `cv-generic-img-${idx}`;
        img.setAttribute('data-cv-generic-img-key', key);

        snapshots.set(key, {
            img,
            innerW: rect.width,
            innerH: rect.height,
            innerRadius: parseFloat(computed.borderTopLeftRadius) || 0,
            posX: 0,
            posY: 0,
            zoom: 1,
            rotation: 0,
            bgColor: 'transparent',
            fit,
        });
    });

    return snapshots;
}

function renderSnapshotToCanvas(doc: Document, snap: PhotoSnapshot, dpr = 2): HTMLCanvasElement {
    const canvas = doc.createElement('canvas');
    canvas.width = Math.max(1, Math.round(snap.innerW * dpr));
    canvas.height = Math.max(1, Math.round(snap.innerH * dpr));
    canvas.style.width = `${snap.innerW}px`;
    canvas.style.height = `${snap.innerH}px`;
    canvas.style.display = 'block';
    canvas.style.pointerEvents = 'none';

    const ctx = canvas.getContext('2d');
    if (!ctx) return canvas;

    ctx.scale(dpr, dpr);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    if (snap.innerRadius > 0) {
        drawRoundedRectPath(ctx, 0, 0, snap.innerW, snap.innerH, snap.innerRadius);
        ctx.clip();
    }

    if (snap.bgColor && snap.bgColor !== 'transparent') {
        ctx.fillStyle = snap.bgColor;
        ctx.fillRect(0, 0, snap.innerW, snap.innerH);
    }

    const imgRatio = snap.img.naturalWidth / snap.img.naturalHeight;
    const boxRatio = snap.innerW / snap.innerH;

    let drawW: number;
    let drawH: number;
    if (snap.fit === 'cover') {
        if (imgRatio > boxRatio) {
            drawH = snap.innerH;
            drawW = snap.innerH * imgRatio;
        } else {
            drawW = snap.innerW;
            drawH = snap.innerW / imgRatio;
        }
    } else {
        if (imgRatio > boxRatio) {
            drawW = snap.innerW;
            drawH = snap.innerW / imgRatio;
        } else {
            drawH = snap.innerH;
            drawW = snap.innerH * imgRatio;
        }
    }

    ctx.save();
    ctx.translate(snap.innerW / 2, snap.innerH / 2);
    ctx.translate(snap.posX, snap.posY);
    ctx.rotate((snap.rotation * Math.PI) / 180);
    ctx.scale(snap.zoom, snap.zoom);
    ctx.drawImage(snap.img, -drawW / 2, -drawH / 2, drawW, drawH);
    ctx.restore();

    return canvas;
}

async function waitForImages(rootEl: HTMLElement): Promise<void> {
    const imgs = Array.from(rootEl.querySelectorAll('img'));
    await Promise.all(
        imgs.map((img) => {
            if (img.complete) return Promise.resolve();
            return new Promise<void>((resolve) => {
                img.addEventListener('load', () => resolve(), { once: true });
                img.addEventListener('error', () => resolve(), { once: true });
            });
        })
    );
}

/**
 * Captures a CV page element using html2canvas with fixes for:
 * 1. Tailwind v4 preflight `img { display: block }` breaking html2canvas FontMetrics baseline
 * 2. html2canvas ignoring CSS `object-fit` (contain/cover) and distorting profile photos
 */
export async function captureCVElement(
    element: HTMLElement,
    backgroundColor: string,
    scale = 2
): Promise<HTMLCanvasElement> {
    await document.fonts.ready;
    await waitForImages(element);

    const photoSnapshots = collectPhotoSnapshots(element);
    const genericSnapshots = collectGenericObjectFitSnapshots(element);

    try {
        return await html2canvas(element, {
            scale,
            useCORS: true,
            allowTaint: true,
            scrollX: 0,
            scrollY: 0,
            backgroundColor,
            onclone: (clonedDoc) => {
                // Ensure html2canvas FontMetrics measuring <img> stays inline in cloned doc too
                const fixStyle = clonedDoc.createElement('style');
                fixStyle.textContent = `
                    body > div[style*="visibility: hidden"] > img {
                        display: inline !important;
                        max-width: none !important;
                        height: 1px !important;
                    }
                `;
                clonedDoc.head.appendChild(fixStyle);

                // Replace photo frames with crisp pre-rendered aspect-ratio-correct canvases
                photoSnapshots.forEach((snap, key) => {
                    const clonedFrame = clonedDoc.querySelector<HTMLElement>(`[data-cv-photo-key="${key}"]`);
                    if (!clonedFrame) return;
                    const clonedCanvas = renderSnapshotToCanvas(clonedDoc, snap, scale);
                    clonedFrame.innerHTML = '';
                    clonedFrame.style.display = 'block';
                    clonedFrame.style.padding = '0';
                    clonedFrame.appendChild(clonedCanvas);
                });

                // Also fix any generic object-fit images (e.g. ClassicCVRenderer)
                genericSnapshots.forEach((snap, key) => {
                    const clonedImg = clonedDoc.querySelector<HTMLImageElement>(`[data-cv-generic-img-key="${key}"]`);
                    if (!clonedImg || !clonedImg.parentNode) return;
                    const clonedCanvas = renderSnapshotToCanvas(clonedDoc, snap, scale);
                    clonedCanvas.className = clonedImg.className;
                    clonedImg.parentNode.replaceChild(clonedCanvas, clonedImg);
                });
            },
        });
    } finally {
        element.querySelectorAll('[data-cv-photo-key]').forEach((el) => el.removeAttribute('data-cv-photo-key'));
        element.querySelectorAll('[data-cv-generic-img-key]').forEach((el) => el.removeAttribute('data-cv-generic-img-key'));
    }
}

export async function exportCVToPDF(
    template: TemplateConfig,
    pagesCount: number,
    name: string
): Promise<boolean> {
    const a4Width = template.pageSize.width;
    const a4Height = template.pageSize.height;

    const page1El = document.getElementById('cv-render-page-1');
    if (!page1El) {
        alert('Page 1 render target not found.');
        return false;
    }

    const pdf = new jsPDF({
        orientation: 'portrait',
        unit: 'px',
        format: [a4Width, a4Height],
    });

    const canvas1 = await captureCVElement(page1El, template.colors.background, 2);
    pdf.addImage(canvas1.toDataURL('image/jpeg', 1.0), 'JPEG', 0, 0, a4Width, a4Height);

    if (pagesCount === 2) {
        const page2El = document.getElementById('cv-render-page-2');
        if (page2El) {
            pdf.addPage([a4Width, a4Height], 'portrait');
            const canvas2 = await captureCVElement(page2El, template.colors.background, 2);
            pdf.addImage(canvas2.toDataURL('image/jpeg', 1.0), 'JPEG', 0, 0, a4Width, a4Height);
        }
    }

    pdf.save(`${name.replace(/\s+/g, '_') || 'CV'}.pdf`);
    return true;
}
