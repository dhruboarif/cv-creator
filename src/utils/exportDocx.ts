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

const NO_BORDERS = {
    top: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
    bottom: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
    left: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
    right: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
};

const NO_TABLE_BORDERS = {
    ...NO_BORDERS,
    insideHorizontal: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
    insideVertical: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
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

function isSectionVisible(data: CVData, key: string, defaultVisible = true): boolean {
    if (data.sectionVisibility && typeof data.sectionVisibility[key] === 'boolean') {
        return data.sectionVisibility[key];
    }
    return defaultVisible;
}

function formatResult(raw: string): string {
    const trimmed = raw.trim();
    if (!trimmed) return '';
    return trimmed;
}

async function renderPhotoPngBytes(data: CVData, shape: 'circle' | 'rectangle' = 'circle'): Promise<Uint8Array | null> {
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

        // Outer white border ring
        const drawShape = (x: number, y: number, w: number, h: number, r: number) => {
            ctx.beginPath();
            if (shape === 'circle') {
                ctx.arc(x + w / 2, y + h / 2, Math.min(w, h) / 2, 0, Math.PI * 2);
            } else {
                ctx.roundRect(x, y, w, h, r);
            }
            ctx.closePath();
        };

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

    const bodyFont = template.fonts.body || 'Calibri';
    const headingFont = template.fonts.heading || bodyFont;
    // Word font sizes are in half-points (20 = 10pt)
    const pt = (val: number) => Math.max(12, Math.round(val * 2));
    const basePt = Math.max(8.5, 9.5 + fontSizeModifier * 0.5);
    const headingPt = Math.max(10.5, 11.5 + fontSizeModifier * 0.5);

    const sectionHeading = (title: string, colorHex: string, borderHex: string, spaceBefore = 220) =>
        new Paragraph({
            spacing: { before: spaceBefore, after: 110 },
            border: {
                bottom: { style: BorderStyle.SINGLE, size: 6, space: 4, color: borderHex },
            },
            children: [
                new TextRun({
                    text: title.toUpperCase(),
                    font: headingFont,
                    bold: true,
                    size: pt(headingPt),
                    color: colorHex,
                }),
            ],
        });

    const bulletLine = (text: string, colorHex: string, indentLeft = 180, sizeOffset = 0, boldPrefix?: string) => {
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
            spacing: { after: 55, line: 270 },
            indent: { left: indentLeft, hanging: 150 },
            children: runs,
        });
    };

    const renderEduBlocks = (items: Education[]): Paragraph[] => {
        const out: Paragraph[] = [];
        const isJustMain = isSectionVisible(data, 'educationJustMain', false);
        for (const edu of items) {
            out.push(
                new Paragraph({
                    spacing: { before: 100, after: 45 },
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
                out.push(bulletLine(d, textHex));
            }
        }
        return out;
    };

    // ── PAGE 1 SIDEBAR ───────────────────────────────────────────
    const photoShape = template.elements.photo?.shape === 'rectangle' ? 'rectangle' : 'circle';
    const photoBytes = await renderPhotoPngBytes(data, photoShape);

    const p1Sidebar: Paragraph[] = [];
    if (photoBytes) {
        p1Sidebar.push(
            new Paragraph({
                alignment: AlignmentType.CENTER,
                spacing: { before: 60, after: 180 },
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
        p1Sidebar.push(sectionHeading('CONTACT', sidebarTextHex, sidebarLineHex, photoBytes ? 80 : 40));
        for (const [label, value] of contactEntries) {
            p1Sidebar.push(
                new Paragraph({
                    spacing: { after: 75, line: 260 },
                    children: [
                        new TextRun({ text: `${label}: `, font: bodyFont, bold: true, size: pt(basePt - 0.3), color: sidebarTextHex }),
                        new TextRun({ text: value.trim(), font: bodyFont, size: pt(basePt - 0.3), color: sidebarTextHex }),
                    ],
                })
            );
        }
    }

    if (data.computerSkills.length > 0) {
        p1Sidebar.push(sectionHeading('COMPUTER SKILLS', sidebarTextHex, sidebarLineHex));
        for (const skill of data.computerSkills) {
            if (skill.name?.trim()) p1Sidebar.push(bulletLine(skill.name.trim(), sidebarTextHex, 160));
        }
    }

    if (data.technicalSkills.length > 0) {
        p1Sidebar.push(sectionHeading('KEY SKILLS', sidebarTextHex, sidebarLineHex));
        for (const skill of data.technicalSkills) {
            if (skill.name?.trim()) p1Sidebar.push(bulletLine(skill.name.trim(), sidebarTextHex, 160));
        }
    }

    if (p1Sidebar.length === 0) {
        p1Sidebar.push(new Paragraph({ text: '' }));
    }

    // ── PAGE 1 MAIN ──────────────────────────────────────────────
    const p1Main: Paragraph[] = [
        new Paragraph({
            spacing: { before: 40, after: data.personal.profession?.trim() ? 40 : 120 },
            border: data.personal.profession?.trim()
                ? undefined
                : { bottom: { style: BorderStyle.SINGLE, size: 18, space: 10, color: primaryHex } },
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
        p1Main.push(
            new Paragraph({
                spacing: { after: 120 },
                border: { bottom: { style: BorderStyle.SINGLE, size: 18, space: 10, color: primaryHex } },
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

    if (data.careerObjective?.trim()) {
        p1Main.push(sectionHeading('CAREER SUMMARY', primaryHex, lineHex, 140));
        p1Main.push(
            new Paragraph({
                alignment: AlignmentType.JUSTIFIED,
                spacing: { after: 100, line: 280 },
                children: [
                    new TextRun({ text: data.careerObjective.trim(), font: bodyFont, size: pt(basePt), color: textHex }),
                ],
            })
        );
    }

    if (isSectionVisible(data, 'experience', true) && data.experience.length > 0) {
        p1Main.push(sectionHeading('WORK EXPERIENCE', primaryHex, lineHex));
        for (const exp of data.experience) {
            p1Main.push(
                new Paragraph({
                    spacing: { before: 80, after: 25 },
                    children: [
                        new TextRun({ text: exp.title || 'Position', font: headingFont, bold: true, size: pt(basePt + 0.8), color: textHex }),
                    ],
                })
            );
            if (exp.company) {
                p1Main.push(
                    new Paragraph({
                        spacing: { after: 20 },
                        children: [new TextRun({ text: exp.company, font: bodyFont, size: pt(basePt), color: textHex })],
                    })
                );
            }
            if (exp.duration) {
                p1Main.push(
                    new Paragraph({
                        spacing: { after: 55 },
                        children: [new TextRun({ text: `Duration: ${exp.duration}`, font: bodyFont, size: pt(basePt - 0.5), color: '475569' })],
                    })
                );
            }
            if (exp.responsibilities.length > 0) {
                p1Main.push(
                    new Paragraph({
                        spacing: { after: 40 },
                        children: [new TextRun({ text: 'Responsibilities:', font: bodyFont, bold: true, size: pt(basePt - 0.3), color: textHex })],
                    })
                );
                for (const resp of exp.responsibilities) {
                    if (resp?.trim()) p1Main.push(bulletLine(resp.trim(), textHex));
                }
            }
        }
    }

    if (template.educationPage !== 2 && data.education.length > 0) {
        const eduSlice = template.educationPage === 'split' ? data.education.slice(0, 1) : data.education;
        p1Main.push(sectionHeading('EDUCATIONAL QUALIFICATIONS', primaryHex, lineHex));
        p1Main.push(...renderEduBlocks(eduSlice));
    }

    const buildPageTable = (sidebarChildren: Paragraph[], mainChildren: Paragraph[]) =>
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

    const sections: Array<{ properties: Record<string, unknown>; children: Array<Table | Paragraph> }> = [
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
        const p2Sidebar: Paragraph[] = [];

        if (data.languages.length > 0) {
            p2Sidebar.push(sectionHeading('LANGUAGE SKILLS', sidebarTextHex, sidebarLineHex, 40));
            for (const lang of data.languages) {
                const label = lang.proficiency ? `${lang.name} — ${lang.proficiency}` : lang.name;
                p2Sidebar.push(bulletLine(label, sidebarTextHex, 160));
                const skills = [lang.reading && 'Reading', lang.writing && 'Writing', lang.speaking && 'Speaking'].filter(Boolean).join(', ');
                if (skills) {
                    p2Sidebar.push(
                        new Paragraph({
                            indent: { left: 200 },
                            spacing: { after: 65 },
                            children: [
                                new TextRun({ text: `(${skills})`, font: bodyFont, size: pt(basePt - 1.2), color: mutedSidebarHex }),
                            ],
                        })
                    );
                }
            }
        }

        if (isSectionVisible(data, 'hobbies', true) && data.hobbies.length > 0) {
            p2Sidebar.push(sectionHeading('HOBBIES', sidebarTextHex, sidebarLineHex));
            for (const hobby of data.hobbies) {
                if (hobby?.trim()) p2Sidebar.push(bulletLine(hobby.trim(), sidebarTextHex, 160));
            }
        }

        if (isSectionVisible(data, 'trainings', true) && data.trainings && data.trainings.length > 0) {
            p2Sidebar.push(sectionHeading('TRAININGS & CERTIFICATIONS', sidebarTextHex, sidebarLineHex));
            for (const tr of data.trainings) {
                if (tr.name) {
                    p2Sidebar.push(
                        new Paragraph({
                            spacing: { after: 30 },
                            indent: { left: 160, hanging: 140 },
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
                            spacing: { after: 75 },
                            children: [new TextRun({ text: meta, font: bodyFont, size: pt(basePt - 1), color: mutedSidebarHex })],
                        })
                    );
                }
            }
        }

        if (isSectionVisible(data, 'certificates', false) && data.certificates && data.certificates.length > 0) {
            p2Sidebar.push(sectionHeading('CERTIFICATES', sidebarTextHex, sidebarLineHex));
            for (const cert of data.certificates) {
                if (cert.name) p2Sidebar.push(bulletLine(cert.name, sidebarTextHex, 160));
                const meta = [cert.issuer, cert.date].filter(Boolean).join(' · ');
                if (meta) {
                    p2Sidebar.push(
                        new Paragraph({
                            indent: { left: 200 },
                            spacing: { after: 75 },
                            children: [new TextRun({ text: meta, font: bodyFont, size: pt(basePt - 1), color: mutedSidebarHex })],
                        })
                    );
                }
            }
        }

        // Signature block near bottom
        p2Sidebar.push(
            new Paragraph({
                spacing: { before: 1200, after: 55 },
                border: { top: { style: BorderStyle.SINGLE, size: 12, space: 6, color: sidebarTextHex } },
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
                spacing: { after: 60 },
                children: [
                    new TextRun({
                        text: (data.personal.name || '').toUpperCase(),
                        font: bodyFont,
                        bold: true,
                        size: pt(basePt + 0.5),
                        color: sidebarTextHex,
                    }),
                ],
            })
        );

        const p2Main: Paragraph[] = [];

        if ((template.educationPage === 2 && data.education.length > 0) || (template.educationPage === 'split' && data.education.length > 1)) {
            const title = template.educationPage === 'split' ? 'EDUCATIONAL QUALIFICATIONS (CONT.)' : 'EDUCATIONAL QUALIFICATIONS';
            const slice = template.educationPage === 'split' ? data.education.slice(1) : data.education;
            p2Main.push(sectionHeading(title, primaryHex, lineHex, 40));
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
            p2Main.push(sectionHeading('PERSONAL INFORMATION', primaryHex, lineHex, p2Main.length === 0 ? 40 : 220));
            for (const [label, value] of infoItems) {
                p2Main.push(bulletLine(value.trim(), textHex, 180, 0, `${label}: `));
            }
            if (data.personal.permanentAddress?.trim()) {
                p2Main.push(bulletLine('', textHex, 180, 0, 'Permanent Address:'));
                for (const part of data.personal.permanentAddress.split(',')) {
                    const clean = part.trim();
                    if (clean) p2Main.push(bulletLine(clean, textHex, 420));
                }
            }
        }

        if (isSectionVisible(data, 'projects', false) && data.projects.length > 0) {
            p2Main.push(sectionHeading('PROJECTS', primaryHex, lineHex));
            for (const proj of data.projects) {
                p2Main.push(
                    new Paragraph({
                        spacing: { before: 70, after: 30 },
                        children: [new TextRun({ text: proj.name, font: headingFont, bold: true, size: pt(basePt + 0.6), color: textHex })],
                    })
                );
                if (proj.description) {
                    p2Main.push(
                        new Paragraph({
                            alignment: AlignmentType.JUSTIFIED,
                            spacing: { after: 70, line: 270 },
                            children: [new TextRun({ text: proj.description, font: bodyFont, size: pt(basePt), color: textHex })],
                        })
                    );
                }
            }
        }

        if (isSectionVisible(data, 'volunteering', false) && data.volunteering && data.volunteering.length > 0) {
            p2Main.push(sectionHeading('VOLUNTEERING & ACTIVITIES', primaryHex, lineHex));
            for (const vol of data.volunteering) {
                p2Main.push(
                    new Paragraph({
                        spacing: { before: 70, after: 20 },
                        children: [new TextRun({ text: vol.role, font: headingFont, bold: true, size: pt(basePt + 0.6), color: textHex })],
                    })
                );
                const orgLine = [vol.organization, vol.duration].filter(Boolean).join(' · ');
                if (orgLine) {
                    p2Main.push(
                        new Paragraph({
                            spacing: { after: 30 },
                            children: [new TextRun({ text: orgLine, font: bodyFont, size: pt(basePt - 0.3), color: '475569' })],
                        })
                    );
                }
                if (vol.description) {
                    p2Main.push(
                        new Paragraph({
                            alignment: AlignmentType.JUSTIFIED,
                            spacing: { after: 70, line: 270 },
                            children: [new TextRun({ text: vol.description, font: bodyFont, size: pt(basePt), color: textHex })],
                        })
                    );
                }
            }
        }

        if (isSectionVisible(data, 'references', false) && data.references && data.references.length > 0) {
            p2Main.push(sectionHeading('REFERENCES', primaryHex, lineHex));
            for (const ref of data.references) {
                p2Main.push(
                    new Paragraph({
                        spacing: { before: 70, after: 20 },
                        children: [new TextRun({ text: ref.name, font: headingFont, bold: true, size: pt(basePt + 0.6), color: textHex })],
                    })
                );
                if (ref.designation) p2Main.push(new Paragraph({ spacing: { after: 15 }, children: [new TextRun({ text: ref.designation, font: bodyFont, size: pt(basePt), color: textHex })] }));
                if (ref.organization) p2Main.push(new Paragraph({ spacing: { after: 15 }, children: [new TextRun({ text: ref.organization, font: bodyFont, size: pt(basePt), color: textHex })] }));
                const contact = [ref.phone && `Phone: ${ref.phone}`, ref.email && `Email: ${ref.email}`].filter(Boolean).join(' | ');
                if (contact) p2Main.push(new Paragraph({ spacing: { after: 65 }, children: [new TextRun({ text: contact, font: bodyFont, size: pt(basePt - 0.5), color: '475569' })] }));
            }
        }

        if (isSectionVisible(data, 'declaration', true) && data.declaration?.trim()) {
            p2Main.push(sectionHeading('DECLARATION', primaryHex, lineHex));
            p2Main.push(
                new Paragraph({
                    alignment: AlignmentType.JUSTIFIED,
                    spacing: { after: 80, line: 280 },
                    children: [new TextRun({ text: data.declaration.trim(), font: bodyFont, size: pt(basePt), color: textHex })],
                })
            );
        }

        if (p2Main.length === 0) {
            p2Main.push(new Paragraph({ text: '' }));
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
