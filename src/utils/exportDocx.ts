import {
    AlignmentType,
    BorderStyle,
    Document,
    HeightRule,
    ImageRun,
    Packer,
    Paragraph,
    ShadingType,
    Table,
    TableCell,
    TableLayoutType,
    TableRow,
    TextRun,
    VerticalAlign,
    WidthType,
} from 'docx';
import { saveAs } from 'file-saver';
import type { CVData, Education, TemplateConfig } from '../types';

// A4 dimensions in twips (1 inch = 1440 twips; 210mm x 297mm)
const A4_WIDTH = 11906;
const A4_HEIGHT = 16838;
const SIDEBAR_WIDTH = 4050; // ~34% (matches 270px / 794px)
const MAIN_WIDTH = A4_WIDTH - SIDEBAR_WIDTH; // 7856 twips (~66%)
const SIDEBAR_INNER_WIDTH = SIDEBAR_WIDTH - 360 - 320; // 3370 twips
const MAIN_INNER_WIDTH = MAIN_WIDTH - 460 - 460; // 6936 twips

type DocBlock = Paragraph | Table;

const NO_BORDERS = {
    top: { style: BorderStyle.NONE, size: 0, color: 'auto' },
    bottom: { style: BorderStyle.NONE, size: 0, color: 'auto' },
    left: { style: BorderStyle.NONE, size: 0, color: 'auto' },
    right: { style: BorderStyle.NONE, size: 0, color: 'auto' },
};

const NO_TABLE_BORDERS = {
    ...NO_BORDERS,
    insideHorizontal: { style: BorderStyle.NONE, size: 0, color: 'auto' },
    insideVertical: { style: BorderStyle.NONE, size: 0, color: 'auto' },
};

function cleanHex(color: string | undefined, fallback: string): string {
    const raw = (color || fallback).trim();
    const match = raw.match(/^#?([0-9a-fA-F]{6})$/);
    if (match) return match[1].toUpperCase();
    const shortMatch = raw.match(/^#?([0-9a-fA-F]{3})$/);
    if (shortMatch) {
        const s = shortMatch[1];
        return `${s[0]}${s[0]}${s[1]}${s[1]}${s[2]}${s[2]}`.toUpperCase();
    }
    return fallback.replace('#', '').toUpperCase();
}

function isLightHex(hex: string): boolean {
    const r = parseInt(hex.slice(0, 2), 16);
    const g = parseInt(hex.slice(2, 4), 16);
    const b = parseInt(hex.slice(4, 6), 16);
    return (0.299 * r + 0.587 * g + 0.114 * b) > 170;
}

function resolveWordFont(fontName?: string): string {
    const f = (fontName || '').toLowerCase();
    // Map Google web fonts that aren't installed locally in MS Word to clean sans-serif equivalents
    // so Word doesn't fall back to Times New Roman (serif).
    if (!f || f.includes('montserrat') || f.includes('inter') || f.includes('open sans') || f.includes('poppins') || f.includes('roboto') || f.includes('lato')) {
        return 'Calibri';
    }
    return fontName!;
}

function isSectionVisible(data: CVData, key: string, defaultVisible = true): boolean {
    if (data.sectionVisibility && typeof data.sectionVisibility[key] === 'boolean') {
        return data.sectionVisibility[key];
    }
    return defaultVisible;
}

function formatResult(raw: string): string {
    return raw.trim();
}

async function renderPhotoPngBytes(
    data: CVData,
    shape: 'circle' | 'rectangle' = 'circle',
    ringBgHex = 'FFFFFF'
): Promise<Uint8Array | null> {
    if (!data.photo) return null;
    try {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        await new Promise<void>((resolve, reject) => {
            img.onload = () => resolve();
            img.onerror = () => reject(new Error('Photo load failed'));
            img.src = data.photo as string;
        });
        if (!img.naturalWidth || !img.naturalHeight) return null;

        const size = 320;
        const border = 10;
        const innerSize = size - border * 2;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;

        // Paint corner background to match sidebarBg so no white box corners appear in Word
        ctx.fillStyle = `#${ringBgHex}`;
        ctx.fillRect(0, 0, size, size);

        const drawShape = (x: number, y: number, w: number, h: number, r: number) => {
            ctx.beginPath();
            if (shape === 'circle') {
                ctx.arc(x + w / 2, y + h / 2, Math.min(w, h) / 2, 0, Math.PI * 2);
            } else {
                ctx.roundRect(x, y, w, h, r);
            }
            ctx.closePath();
        };

        // White border ring
        drawShape(0, 0, size, size, 24);
        ctx.fillStyle = '#FFFFFF';
        ctx.fill();

        ctx.save();
        drawShape(border, border, innerSize, innerSize, 16);
        ctx.clip();

        ctx.fillStyle = '#0F172A';
        ctx.fillRect(border, border, innerSize, innerSize);

        // Preserve exact aspect ratio (object-fit: contain, matching CVRenderer)
        const imgRatio = img.naturalWidth / img.naturalHeight;
        let drawW = innerSize;
        let drawH = innerSize;
        if (imgRatio > 1) {
            drawH = innerSize / imgRatio;
        } else {
            drawW = innerSize * imgRatio;
        }

        const pos = data.photoPosition || { x: 0, y: 0 };
        const scaleRatio = innerSize / 150;
        ctx.translate(size / 2 + pos.x * scaleRatio, size / 2 + pos.y * scaleRatio);
        ctx.rotate(((data.photoRotation || 0) * Math.PI) / 180);
        const zoom = data.photoZoom || 1;
        ctx.scale(zoom, zoom);
        ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);
        ctx.restore();

        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
        if (!blob) return null;
        return new Uint8Array(await blob.arrayBuffer());
    } catch {
        return null;
    }
}

export async function exportCVToDocx(
    data: CVData,
    template: TemplateConfig,
    pagesCount: number,
    fontSizeModifier = 0
): Promise<void> {
    const primaryHex = cleanHex(template.colors.primary, '0C4A6E');
    const sidebarBgHex = cleanHex(template.colors.sidebarBg, 'E9ECEF');
    const sidebarTextHex = cleanHex(template.colors.sidebarText, isLightHex(sidebarBgHex) ? '1E293B' : 'FFFFFF');
    const sidebarLineHex = isLightHex(sidebarBgHex) ? cleanHex(template.colors.accent, '94A3B8') : '94A3B8';
    const mainBgHex = cleanHex(template.colors.background, 'FFFFFF');
    const textHex = cleanHex(template.colors.text, '1E293B');
    const lineHex = cleanHex(template.colors.accent, 'A0AEC0');
    const mutedSidebarHex = isLightHex(sidebarBgHex) ? '475569' : 'CBD5E1';

    const bodyFont = resolveWordFont(template.fonts.body);
    const headingFont = resolveWordFont(template.fonts.heading);
    // Word font sizes are in half-points (20 = 10pt)
    const pt = (val: number) => Math.max(12, Math.round(val * 2));
    const basePt = Math.max(8.5, 9.5 + fontSizeModifier * 0.5);
    const headingPt = Math.max(10.5, 11.5 + fontSizeModifier * 0.5);

    const spacer = (heightTwips = 160, bgHex?: string) =>
        new Paragraph({
            spacing: { before: 0, after: 0, line: heightTwips },
            shading: bgHex ? { fill: bgHex, type: ShadingType.CLEAR, color: 'auto' } : undefined,
            children: [new TextRun({ text: '', size: 2 })],
        });

    /**
     * Renders a section heading with a crisp bottom rule using a borderless 1-cell
     * table instead of Paragraph `<w:pBdr>`. Microsoft Word notoriously leaves white
     * horizontal stripes around `<w:pBdr>` inside shaded table cells; putting the
     * rule on a cell border eliminates those white gaps completely.
     */
    const sectionHeading = (
        title: string,
        colorHex: string,
        borderHex: string,
        bgHex: string,
        widthTwips: number,
        addTopGap = true
    ): DocBlock[] => {
        const blocks: DocBlock[] = [];
        if (addTopGap) blocks.push(spacer(180, bgHex));
        blocks.push(
            new Table({
                width: { size: widthTwips, type: WidthType.DXA },
                layout: TableLayoutType.FIXED,
                borders: NO_TABLE_BORDERS,
                columnWidths: [widthTwips],
                rows: [
                    new TableRow({
                        children: [
                            new TableCell({
                                width: { size: widthTwips, type: WidthType.DXA },
                                shading: { fill: bgHex, type: ShadingType.CLEAR, color: 'auto' },
                                margins: { top: 0, bottom: 55, left: 0, right: 0 },
                                borders: {
                                    top: { style: BorderStyle.NONE, size: 0, color: 'auto' },
                                    left: { style: BorderStyle.NONE, size: 0, color: 'auto' },
                                    right: { style: BorderStyle.NONE, size: 0, color: 'auto' },
                                    bottom: { style: BorderStyle.SINGLE, size: 6, color: borderHex },
                                },
                                children: [
                                    new Paragraph({
                                        spacing: { before: 0, after: 0 },
                                        shading: { fill: bgHex, type: ShadingType.CLEAR, color: 'auto' },
                                        children: [
                                            new TextRun({
                                                text: title.toUpperCase(),
                                                font: headingFont,
                                                bold: true,
                                                size: pt(headingPt),
                                                color: colorHex,
                                            }),
                                        ],
                                    }),
                                ],
                            }),
                        ],
                    }),
                ],
            })
        );
        blocks.push(spacer(95, bgHex));
        return blocks;
    };

    const bulletLine = (
        text: string,
        colorHex: string,
        bgHex: string,
        indentLeft = 180,
        sizeOffset = 0,
        boldPrefix?: string
    ) => {
        const runs: TextRun[] = [
            new TextRun({ text: '•  ', font: bodyFont, size: pt(basePt + sizeOffset), color: colorHex, bold: true }),
        ];
        if (boldPrefix) {
            runs.push(
                new TextRun({ text: boldPrefix, font: bodyFont, size: pt(basePt + sizeOffset), color: colorHex, bold: true })
            );
        }
        runs.push(new TextRun({ text, font: bodyFont, size: pt(basePt + sizeOffset), color: colorHex }));
        return new Paragraph({
            spacing: { before: 0, after: 55, line: 270 },
            indent: { left: indentLeft, hanging: 150 },
            shading: { fill: bgHex, type: ShadingType.CLEAR, color: 'auto' },
            children: runs,
        });
    };

    const renderEduBlocks = (items: Education[]): Paragraph[] => {
        const out: Paragraph[] = [];
        const isJustMain = isSectionVisible(data, 'educationJustMain', false);
        for (const edu of items) {
            out.push(
                new Paragraph({
                    spacing: { before: 90, after: 40 },
                    shading: { fill: mainBgHex, type: ShadingType.CLEAR, color: 'auto' },
                    children: [
                        new TextRun({
                            text: edu.degree || 'Qualification',
                            font: headingFont,
                            bold: true,
                            size: pt(basePt + 0.8),
                            color: textHex,
                        }),
                    ],
                })
            );
            const details: string[] = [];
            if (!isJustMain) {
                if (edu.institution) details.push(`Institution: ${edu.institution}`);
                if (edu.university) details.push(`University: ${edu.university}`);
                if (edu.board) details.push(`Board: ${edu.board}`);
            }
            if (edu.group) details.push(`Group: ${edu.group}`);
            if (!isJustMain && edu.session) details.push(`Session: ${edu.session}`);
            if (edu.passingYear) details.push(`Passing Year: ${edu.passingYear}`);
            if (edu.result) details.push(`Result: ${formatResult(edu.result)}`);
            for (const d of details) {
                out.push(bulletLine(d, textHex, mainBgHex));
            }
        }
        return out;
    };

    // ── PAGE 1 SIDEBAR ───────────────────────────────────────────
    const photoShape = template.elements.photo?.shape === 'rectangle' ? 'rectangle' : 'circle';
    const photoBytes = await renderPhotoPngBytes(data, photoShape, sidebarBgHex);

    const p1Sidebar: DocBlock[] = [];
    if (photoBytes) {
        p1Sidebar.push(
            new Paragraph({
                alignment: AlignmentType.CENTER,
                spacing: { before: 60, after: 140 },
                shading: { fill: sidebarBgHex, type: ShadingType.CLEAR, color: 'auto' },
                children: [
                    new ImageRun({
                        type: 'png',
                        data: photoBytes,
                        transformation: { width: 132, height: 132 },
                    }),
                ],
            })
        );
    }

    const contactEntries: Array<[string, string]> = [
        ['Phone', data.personal.phone],
        ['Email', data.personal.email],
        ['Address', data.personal.address],
        ['Website', data.personal.website],
        ['LinkedIn', data.personal.linkedin],
        ['GitHub', data.personal.github],
    ].filter(([, v]) => v && v.trim()) as Array<[string, string]>;

    if (contactEntries.length > 0) {
        p1Sidebar.push(...sectionHeading('CONTACT', sidebarTextHex, sidebarLineHex, sidebarBgHex, SIDEBAR_INNER_WIDTH, Boolean(photoBytes)));
        for (const [label, value] of contactEntries) {
            p1Sidebar.push(
                new Paragraph({
                    spacing: { before: 0, after: 75, line: 260 },
                    shading: { fill: sidebarBgHex, type: ShadingType.CLEAR, color: 'auto' },
                    children: [
                        new TextRun({ text: `${label}: `, font: bodyFont, bold: true, size: pt(basePt - 0.3), color: sidebarTextHex }),
                        new TextRun({ text: value.trim(), font: bodyFont, size: pt(basePt - 0.3), color: sidebarTextHex }),
                    ],
                })
            );
        }
    }

    if (data.computerSkills.length > 0) {
        p1Sidebar.push(...sectionHeading('COMPUTER SKILLS', sidebarTextHex, sidebarLineHex, sidebarBgHex, SIDEBAR_INNER_WIDTH, true));
        for (const skill of data.computerSkills) {
            if (skill.name?.trim()) p1Sidebar.push(bulletLine(skill.name.trim(), sidebarTextHex, sidebarBgHex, 160));
        }
    }

    if (data.technicalSkills.length > 0) {
        p1Sidebar.push(...sectionHeading('KEY SKILLS', sidebarTextHex, sidebarLineHex, sidebarBgHex, SIDEBAR_INNER_WIDTH, true));
        for (const skill of data.technicalSkills) {
            if (skill.name?.trim()) p1Sidebar.push(bulletLine(skill.name.trim(), sidebarTextHex, sidebarBgHex, 160));
        }
    }

    if (p1Sidebar.length === 0) {
        p1Sidebar.push(spacer(100, sidebarBgHex));
    }

    // ── PAGE 1 MAIN ──────────────────────────────────────────────
    const nameBlockChildren: Paragraph[] = [
        new Paragraph({
            spacing: { before: 0, after: data.personal.profession?.trim() ? 30 : 0 },
            shading: { fill: mainBgHex, type: ShadingType.CLEAR, color: 'auto' },
            children: [
                new TextRun({
                    text: (data.personal.name || 'YOUR NAME').toUpperCase(),
                    font: headingFont,
                    bold: true,
                    size: pt(21),
                    color: primaryHex,
                }),
            ],
        }),
    ];

    if (data.personal.profession?.trim()) {
        nameBlockChildren.push(
            new Paragraph({
                spacing: { before: 0, after: 0 },
                shading: { fill: mainBgHex, type: ShadingType.CLEAR, color: 'auto' },
                children: [
                    new TextRun({
                        text: data.personal.profession.trim(),
                        font: bodyFont,
                        size: pt(11.5),
                        color: '64748B',
                    }),
                ],
            })
        );
    }

    const p1Main: DocBlock[] = [
        new Table({
            width: { size: MAIN_INNER_WIDTH, type: WidthType.DXA },
            layout: TableLayoutType.FIXED,
            borders: NO_TABLE_BORDERS,
            columnWidths: [MAIN_INNER_WIDTH],
            rows: [
                new TableRow({
                    children: [
                        new TableCell({
                            width: { size: MAIN_INNER_WIDTH, type: WidthType.DXA },
                            shading: { fill: mainBgHex, type: ShadingType.CLEAR, color: 'auto' },
                            margins: { top: 40, bottom: 130, left: 0, right: 0 },
                            borders: {
                                top: { style: BorderStyle.NONE, size: 0, color: 'auto' },
                                left: { style: BorderStyle.NONE, size: 0, color: 'auto' },
                                right: { style: BorderStyle.NONE, size: 0, color: 'auto' },
                                bottom: { style: BorderStyle.SINGLE, size: 18, color: primaryHex },
                            },
                            children: nameBlockChildren,
                        }),
                    ],
                }),
            ],
        }),
    ];

    if (data.careerObjective?.trim()) {
        p1Main.push(...sectionHeading('CAREER SUMMARY', primaryHex, lineHex, mainBgHex, MAIN_INNER_WIDTH, true));
        p1Main.push(
            new Paragraph({
                alignment: AlignmentType.JUSTIFIED,
                spacing: { before: 0, after: 80, line: 280 },
                shading: { fill: mainBgHex, type: ShadingType.CLEAR, color: 'auto' },
                children: [
                    new TextRun({ text: data.careerObjective.trim(), font: bodyFont, size: pt(basePt), color: textHex }),
                ],
            })
        );
    }

    if (isSectionVisible(data, 'experience', true) && data.experience.length > 0) {
        p1Main.push(...sectionHeading('WORK EXPERIENCE', primaryHex, lineHex, mainBgHex, MAIN_INNER_WIDTH, true));
        for (const exp of data.experience) {
            p1Main.push(
                new Paragraph({
                    spacing: { before: 80, after: 25 },
                    shading: { fill: mainBgHex, type: ShadingType.CLEAR, color: 'auto' },
                    children: [
                        new TextRun({ text: exp.title || 'Position', font: headingFont, bold: true, size: pt(basePt + 0.8), color: textHex }),
                    ],
                })
            );
            if (exp.company) {
                p1Main.push(
                    new Paragraph({
                        spacing: { before: 0, after: 20 },
                        shading: { fill: mainBgHex, type: ShadingType.CLEAR, color: 'auto' },
                        children: [new TextRun({ text: exp.company, font: bodyFont, size: pt(basePt), color: textHex })],
                    })
                );
            }
            if (exp.duration) {
                p1Main.push(
                    new Paragraph({
                        spacing: { before: 0, after: 55 },
                        shading: { fill: mainBgHex, type: ShadingType.CLEAR, color: 'auto' },
                        children: [new TextRun({ text: `Duration: ${exp.duration}`, font: bodyFont, size: pt(basePt - 0.5), color: '475569' })],
                    })
                );
            }
            if (exp.responsibilities.length > 0) {
                p1Main.push(
                    new Paragraph({
                        spacing: { before: 0, after: 40 },
                        shading: { fill: mainBgHex, type: ShadingType.CLEAR, color: 'auto' },
                        children: [new TextRun({ text: 'Responsibilities:', font: bodyFont, bold: true, size: pt(basePt - 0.3), color: textHex })],
                    })
                );
                for (const resp of exp.responsibilities) {
                    if (resp?.trim()) p1Main.push(bulletLine(resp.trim(), textHex, mainBgHex));
                }
            }
        }
    }

    if (template.educationPage !== 2 && data.education.length > 0) {
        const eduSlice = template.educationPage === 'split' ? data.education.slice(0, 1) : data.education;
        p1Main.push(...sectionHeading('EDUCATIONAL QUALIFICATIONS', primaryHex, lineHex, mainBgHex, MAIN_INNER_WIDTH, true));
        p1Main.push(...renderEduBlocks(eduSlice));
    }

    const buildPageTable = (sidebarChildren: DocBlock[], mainChildren: DocBlock[]) =>
        new Table({
            width: { size: A4_WIDTH, type: WidthType.DXA },
            layout: TableLayoutType.FIXED,
            borders: NO_TABLE_BORDERS,
            columnWidths: [SIDEBAR_WIDTH, MAIN_WIDTH],
            rows: [
                new TableRow({
                    height: { value: A4_HEIGHT - 120, rule: HeightRule.ATLEAST },
                    cantSplit: false,
                    children: [
                        new TableCell({
                            width: { size: SIDEBAR_WIDTH, type: WidthType.DXA },
                            shading: { fill: sidebarBgHex, type: ShadingType.CLEAR, color: 'auto' },
                            verticalAlign: VerticalAlign.TOP,
                            margins: { top: 440, bottom: 380, left: 360, right: 320 },
                            borders: NO_BORDERS,
                            children: sidebarChildren,
                        }),
                        new TableCell({
                            width: { size: MAIN_WIDTH, type: WidthType.DXA },
                            shading: { fill: mainBgHex, type: ShadingType.CLEAR, color: 'auto' },
                            verticalAlign: VerticalAlign.TOP,
                            margins: { top: 440, bottom: 380, left: 460, right: 460 },
                            borders: NO_BORDERS,
                            children: mainChildren,
                        }),
                    ],
                }),
            ],
        });

    const sections: Array<{ properties: Record<string, unknown>; children: DocBlock[] }> = [
        {
            properties: {
                page: {
                    size: { width: A4_WIDTH, height: A4_HEIGHT },
                    margin: { top: 0, right: 0, bottom: 0, left: 0, header: 0, footer: 0, gutter: 0 },
                },
            },
            children: [buildPageTable(p1Sidebar, p1Main)],
        },
    ];

    // ── PAGE 2 (if 2-page mode) ──────────────────────────────────
    if (pagesCount === 2) {
        const p2Sidebar: DocBlock[] = [];

        if (data.languages.length > 0) {
            p2Sidebar.push(...sectionHeading('LANGUAGE SKILLS', sidebarTextHex, sidebarLineHex, sidebarBgHex, SIDEBAR_INNER_WIDTH, false));
            for (const lang of data.languages) {
                const label = lang.proficiency ? `${lang.name} — ${lang.proficiency}` : lang.name;
                p2Sidebar.push(bulletLine(label, sidebarTextHex, sidebarBgHex, 160));
                const skills = [lang.reading && 'Reading', lang.writing && 'Writing', lang.speaking && 'Speaking'].filter(Boolean).join(', ');
                if (skills) {
                    p2Sidebar.push(
                        new Paragraph({
                            indent: { left: 200 },
                            spacing: { before: 0, after: 65 },
                            shading: { fill: sidebarBgHex, type: ShadingType.CLEAR, color: 'auto' },
                            children: [
                                new TextRun({ text: `(${skills})`, font: bodyFont, size: pt(basePt - 1.2), color: mutedSidebarHex }),
                            ],
                        })
                    );
                }
            }
        }

        if (isSectionVisible(data, 'hobbies', true) && data.hobbies.length > 0) {
            p2Sidebar.push(...sectionHeading('HOBBIES', sidebarTextHex, sidebarLineHex, sidebarBgHex, SIDEBAR_INNER_WIDTH, p2Sidebar.length > 0));
            for (const hobby of data.hobbies) {
                if (hobby?.trim()) p2Sidebar.push(bulletLine(hobby.trim(), sidebarTextHex, sidebarBgHex, 160));
            }
        }

        if (isSectionVisible(data, 'trainings', true) && data.trainings && data.trainings.length > 0) {
            p2Sidebar.push(...sectionHeading('TRAININGS & CERTIFICATIONS', sidebarTextHex, sidebarLineHex, sidebarBgHex, SIDEBAR_INNER_WIDTH, p2Sidebar.length > 0));
            for (const tr of data.trainings) {
                if (tr.name) {
                    p2Sidebar.push(
                        new Paragraph({
                            spacing: { before: 0, after: 30 },
                            indent: { left: 160, hanging: 140 },
                            shading: { fill: sidebarBgHex, type: ShadingType.CLEAR, color: 'auto' },
                            children: [
                                new TextRun({ text: '•  ', font: bodyFont, size: pt(basePt), color: sidebarTextHex, bold: true }),
                                new TextRun({ text: tr.name, font: bodyFont, size: pt(basePt), color: sidebarTextHex, bold: true }),
                            ],
                        })
                    );
                }
                const meta = [tr.organization, tr.duration, tr.date].filter(Boolean).join(' · ');
                if (meta) {
                    p2Sidebar.push(
                        new Paragraph({
                            indent: { left: 200 },
                            spacing: { before: 0, after: 75 },
                            shading: { fill: sidebarBgHex, type: ShadingType.CLEAR, color: 'auto' },
                            children: [new TextRun({ text: meta, font: bodyFont, size: pt(basePt - 1), color: mutedSidebarHex })],
                        })
                    );
                }
            }
        }

        if (isSectionVisible(data, 'certificates', false) && data.certificates && data.certificates.length > 0) {
            p2Sidebar.push(...sectionHeading('CERTIFICATES', sidebarTextHex, sidebarLineHex, sidebarBgHex, SIDEBAR_INNER_WIDTH, p2Sidebar.length > 0));
            for (const cert of data.certificates) {
                if (cert.name) p2Sidebar.push(bulletLine(cert.name, sidebarTextHex, sidebarBgHex, 160));
                const meta = [cert.issuer, cert.date].filter(Boolean).join(' · ');
                if (meta) {
                    p2Sidebar.push(
                        new Paragraph({
                            indent: { left: 200 },
                            spacing: { before: 0, after: 75 },
                            shading: { fill: sidebarBgHex, type: ShadingType.CLEAR, color: 'auto' },
                            children: [new TextRun({ text: meta, font: bodyFont, size: pt(basePt - 1), color: mutedSidebarHex })],
                        })
                    );
                }
            }
        }

        // Signature block (uses table top border instead of Paragraph <w:pBdr> to avoid white gaps)
        p2Sidebar.push(
            spacer(1100, sidebarBgHex),
            new Table({
                width: { size: SIDEBAR_INNER_WIDTH, type: WidthType.DXA },
                layout: TableLayoutType.FIXED,
                borders: NO_TABLE_BORDERS,
                columnWidths: [SIDEBAR_INNER_WIDTH],
                rows: [
                    new TableRow({
                        children: [
                            new TableCell({
                                width: { size: SIDEBAR_INNER_WIDTH, type: WidthType.DXA },
                                shading: { fill: sidebarBgHex, type: ShadingType.CLEAR, color: 'auto' },
                                margins: { top: 80, bottom: 0, left: 0, right: 0 },
                                borders: {
                                    top: { style: BorderStyle.SINGLE, size: 12, color: sidebarTextHex },
                                    left: { style: BorderStyle.NONE, size: 0, color: 'auto' },
                                    right: { style: BorderStyle.NONE, size: 0, color: 'auto' },
                                    bottom: { style: BorderStyle.NONE, size: 0, color: 'auto' },
                                },
                                children: [
                                    new Paragraph({
                                        spacing: { before: 0, after: 55 },
                                        shading: { fill: sidebarBgHex, type: ShadingType.CLEAR, color: 'auto' },
                                        children: [
                                            new TextRun({
                                                text: 'SIGNATURE',
                                                font: headingFont,
                                                bold: true,
                                                size: pt(basePt + 1.2),
                                                color: sidebarTextHex,
                                            }),
                                        ],
                                    }),
                                    new Paragraph({
                                        spacing: { before: 0, after: 40 },
                                        shading: { fill: sidebarBgHex, type: ShadingType.CLEAR, color: 'auto' },
                                        children: [
                                            new TextRun({
                                                text: (data.personal.name || '').toUpperCase(),
                                                font: bodyFont,
                                                bold: true,
                                                size: pt(basePt + 0.5),
                                                color: sidebarTextHex,
                                            }),
                                        ],
                                    }),
                                ],
                            }),
                        ],
                    }),
                ],
            })
        );

        const p2Main: DocBlock[] = [];

        if ((template.educationPage === 2 && data.education.length > 0) || (template.educationPage === 'split' && data.education.length > 1)) {
            const title = template.educationPage === 'split' ? 'EDUCATIONAL QUALIFICATIONS (CONT.)' : 'EDUCATIONAL QUALIFICATIONS';
            const slice = template.educationPage === 'split' ? data.education.slice(1) : data.education;
            p2Main.push(...sectionHeading(title, primaryHex, lineHex, mainBgHex, MAIN_INNER_WIDTH, false));
            p2Main.push(...renderEduBlocks(slice));
        }

        const infoItems: Array<[string, string]> = [
            ["Father's Name", data.personal.fatherName],
            ["Mother's Name", data.personal.motherName],
            ['Date of Birth', data.personal.dob],
            ['Nationality', data.personal.nationality],
            ['Religion', data.personal.religion],
            ['Gender', data.personal.gender],
            ['Marital Status', data.personal.maritalStatus],
            ['Blood Group', data.personal.bloodGroup],
            ['Height', data.personal.height],
            ['Weight', (data.personal as { weight?: string }).weight || ''],
            ['NID', data.personal.nid],
        ].filter(([, val]) => val && val.trim()) as Array<[string, string]>;

        if (infoItems.length > 0 || data.personal.permanentAddress?.trim()) {
            p2Main.push(...sectionHeading('PERSONAL INFORMATION', primaryHex, lineHex, mainBgHex, MAIN_INNER_WIDTH, p2Main.length > 0));
            for (const [label, value] of infoItems) {
                p2Main.push(bulletLine(value.trim(), textHex, mainBgHex, 180, 0, `${label}: `));
            }
            if (data.personal.permanentAddress?.trim()) {
                p2Main.push(bulletLine('', textHex, mainBgHex, 180, 0, 'Permanent Address:'));
                for (const part of data.personal.permanentAddress.split(',')) {
                    const clean = part.trim();
                    if (clean) p2Main.push(bulletLine(clean, textHex, mainBgHex, 420));
                }
            }
        }

        if (isSectionVisible(data, 'projects', false) && data.projects.length > 0) {
            p2Main.push(...sectionHeading('PROJECTS', primaryHex, lineHex, mainBgHex, MAIN_INNER_WIDTH, p2Main.length > 0));
            for (const proj of data.projects) {
                p2Main.push(
                    new Paragraph({
                        spacing: { before: 70, after: 30 },
                        shading: { fill: mainBgHex, type: ShadingType.CLEAR, color: 'auto' },
                        children: [new TextRun({ text: proj.name, font: headingFont, bold: true, size: pt(basePt + 0.6), color: textHex })],
                    })
                );
                if (proj.description) {
                    p2Main.push(
                        new Paragraph({
                            alignment: AlignmentType.JUSTIFIED,
                            spacing: { before: 0, after: 70, line: 270 },
                            shading: { fill: mainBgHex, type: ShadingType.CLEAR, color: 'auto' },
                            children: [new TextRun({ text: proj.description, font: bodyFont, size: pt(basePt), color: textHex })],
                        })
                    );
                }
            }
        }

        if (isSectionVisible(data, 'volunteering', false) && data.volunteering && data.volunteering.length > 0) {
            p2Main.push(...sectionHeading('VOLUNTEERING & ACTIVITIES', primaryHex, lineHex, mainBgHex, MAIN_INNER_WIDTH, p2Main.length > 0));
            for (const vol of data.volunteering) {
                p2Main.push(
                    new Paragraph({
                        spacing: { before: 70, after: 20 },
                        shading: { fill: mainBgHex, type: ShadingType.CLEAR, color: 'auto' },
                        children: [new TextRun({ text: vol.role, font: headingFont, bold: true, size: pt(basePt + 0.6), color: textHex })],
                    })
                );
                const orgLine = [vol.organization, vol.duration].filter(Boolean).join(' · ');
                if (orgLine) {
                    p2Main.push(
                        new Paragraph({
                            spacing: { before: 0, after: 30 },
                            shading: { fill: mainBgHex, type: ShadingType.CLEAR, color: 'auto' },
                            children: [new TextRun({ text: orgLine, font: bodyFont, size: pt(basePt - 0.3), color: '475569' })],
                        })
                    );
                }
                if (vol.description) {
                    p2Main.push(
                        new Paragraph({
                            alignment: AlignmentType.JUSTIFIED,
                            spacing: { before: 0, after: 70, line: 270 },
                            shading: { fill: mainBgHex, type: ShadingType.CLEAR, color: 'auto' },
                            children: [new TextRun({ text: vol.description, font: bodyFont, size: pt(basePt), color: textHex })],
                        })
                    );
                }
            }
        }

        if (isSectionVisible(data, 'references', false) && data.references && data.references.length > 0) {
            p2Main.push(...sectionHeading('REFERENCES', primaryHex, lineHex, mainBgHex, MAIN_INNER_WIDTH, p2Main.length > 0));
            for (const ref of data.references) {
                p2Main.push(
                    new Paragraph({
                        spacing: { before: 70, after: 20 },
                        shading: { fill: mainBgHex, type: ShadingType.CLEAR, color: 'auto' },
                        children: [new TextRun({ text: ref.name, font: headingFont, bold: true, size: pt(basePt + 0.6), color: textHex })],
                    })
                );
                if (ref.designation) p2Main.push(new Paragraph({ spacing: { before: 0, after: 15 }, shading: { fill: mainBgHex, type: ShadingType.CLEAR, color: 'auto' }, children: [new TextRun({ text: ref.designation, font: bodyFont, size: pt(basePt), color: textHex })] }));
                if (ref.organization) p2Main.push(new Paragraph({ spacing: { before: 0, after: 15 }, shading: { fill: mainBgHex, type: ShadingType.CLEAR, color: 'auto' }, children: [new TextRun({ text: ref.organization, font: bodyFont, size: pt(basePt), color: textHex })] }));
                const contact = [ref.phone && `Phone: ${ref.phone}`, ref.email && `Email: ${ref.email}`].filter(Boolean).join(' | ');
                if (contact) p2Main.push(new Paragraph({ spacing: { before: 0, after: 65 }, shading: { fill: mainBgHex, type: ShadingType.CLEAR, color: 'auto' }, children: [new TextRun({ text: contact, font: bodyFont, size: pt(basePt - 0.5), color: '475569' })] }));
            }
        }

        if (isSectionVisible(data, 'declaration', true) && data.declaration?.trim()) {
            p2Main.push(...sectionHeading('DECLARATION', primaryHex, lineHex, mainBgHex, MAIN_INNER_WIDTH, p2Main.length > 0));
            p2Main.push(
                new Paragraph({
                    alignment: AlignmentType.JUSTIFIED,
                    spacing: { before: 0, after: 80, line: 280 },
                    shading: { fill: mainBgHex, type: ShadingType.CLEAR, color: 'auto' },
                    children: [new TextRun({ text: data.declaration.trim(), font: bodyFont, size: pt(basePt), color: textHex })],
                })
            );
        }

        if (p2Main.length === 0) {
            p2Main.push(spacer(100, mainBgHex));
        }

        sections.push({
            properties: {
                page: {
                    size: { width: A4_WIDTH, height: A4_HEIGHT },
                    margin: { top: 0, right: 0, bottom: 0, left: 0, header: 0, footer: 0, gutter: 0 },
                },
            },
            children: [buildPageTable(p2Sidebar, p2Main)],
        });
    }

    const doc = new Document({
        creator: 'CV Creator Pro by Dhrubo Computers',
        title: `${data.personal.name || 'CV'} - Curriculum Vitae`,
        sections: sections as any,
    });

    const blob = await Packer.toBlob(doc);
    const safeName = (data.personal.name || 'CV').trim().replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, '_');
    saveAs(blob, `${safeName || 'CV'}.docx`);
}
