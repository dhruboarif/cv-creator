import React, { useState } from 'react';
import { useCVStore } from '../../store/cvStore';
import { saveAs } from 'file-saver';
import { Document, Packer, Paragraph, HeadingLevel, AlignmentType } from 'docx';
import {
    FileText, Image as ImageIcon, Printer, FileDown, ArrowRight,
    HardDrive, CheckCircle2, AlertCircle, RefreshCw
} from 'lucide-react';
import CVRenderer from '../../renderer/CVRenderer';
import { captureCVElement, exportCVToPDF } from '../../utils/exportPdf';
import {
    connectGoogleDrive,
    getDriveConfig,
    isDriveConnected,
    subscribeDriveStatus,
    syncProfileAfterExport,
} from '../../utils/googleDrive';

const ExportPanel: React.FC = () => {
    const { cvData, templates, currentTemplateId, pagesCount, saveProfile, setActiveTab } = useCVStore();
    const activeTemplate = templates.find((t) => t.id === currentTemplateId) || templates[0];
    const [downloading, setDownloading] = useState(false);
    const [syncingDrive, setSyncingDrive] = useState(false);
    const [driveConnected, setDriveConnected] = useState(() => isDriveConnected());
    const [statusMsg, setStatusMsg] = useState<{ text: string; type: 'success' | 'error' } | null>(null);
    const driveCfg = getDriveConfig();

    React.useEffect(() => {
        return subscribeDriveStatus(() => {
            setDriveConnected(isDriveConnected());
        });
    }, []);

    const showStatus = (text: string, type: 'success' | 'error' = 'success') => {
        setStatusMsg({ text, type });
        setTimeout(() => {
            setStatusMsg((curr) => (curr?.text === text ? null : curr));
        }, 6000);
    };

    const autoSaveToDrive = async (exportLabel: string) => {
        const saved = saveProfile();
        setSyncingDrive(true);
        try {
            const res = await syncProfileAfterExport(saved);
            setDriveConnected(isDriveConnected());
            if (res.driveSynced) {
                const verb = res.driveAction === 'updated' ? 'আগেরটা রিপ্লেস করে আপডেট' : 'নতুনভাবে সেভ';
                showStatus(`"${saved.name}" (${exportLabel}) Google Drive ফোল্ডারে (${res.folderName}) ${verb} হয়েছে!`);
            } else if (res.reason === 'error') {
                showStatus(`লোকালি সেভ হয়েছে, কিন্তু Google Drive সিঙ্ক ব্যর্থ: ${res.error}`, 'error');
            } else if (res.reason === 'not_connected') {
                showStatus(`"${saved.name}" লোকালি সেভ হয়েছে। Google Drive-এ অটো-সেভ করতে উপরে Connect করুন।`);
            } else {
                showStatus(`"${saved.name}" লোকালি সেভ হয়েছে।`);
            }
        } finally {
            setSyncingDrive(false);
        }
    };

    const handleConnectDriveQuick = async () => {
        if (!driveCfg.clientId) {
            setActiveTab('saved');
            return;
        }
        setSyncingDrive(true);
        try {
            await connectGoogleDrive(driveCfg.clientId);
            setDriveConnected(true);
            showStatus('Google Drive সংযুক্ত হয়েছে! এখন Export করলেই অটো সেভ ও আপডেট হবে।');
        } catch (err: any) {
            setDriveConnected(false);
            showStatus(err?.message || 'Google Drive সংযোগ ব্যর্থ হয়েছে।', 'error');
        } finally {
            setSyncingDrive(false);
        }
    };

    const handleExportPDF = async () => {
        setDownloading(true);
        try {
            const ok = await exportCVToPDF(activeTemplate, pagesCount, cvData.personal.name);
            if (ok) {
                await autoSaveToDrive('PDF');
            }
        } catch (e) {
            console.error('PDF Generation failed:', e);
            alert('Could not export PDF. Please verify parameters.');
        } finally {
            setDownloading(false);
        }
    };

    const handleExportDocx = async () => {
        // Generate editable DOCX
        const personal = cvData.personal;

        const children = [
            new Paragraph({
                text: personal.name || 'YOUR NAME',
                heading: HeadingLevel.HEADING_1,
                alignment: AlignmentType.CENTER,
            }),
            new Paragraph({
                text: personal.profession || 'Profession',
                alignment: AlignmentType.CENTER,
            }),
            new Paragraph({
                text: `${personal.email} | ${personal.phone} | ${personal.address}`,
                alignment: AlignmentType.CENTER,
            }),
            new Paragraph({ text: '' }), // spacer
        ];

        if (cvData.careerObjective) {
            children.push(
                new Paragraph({ text: 'CAREER OBJECTIVE', heading: HeadingLevel.HEADING_2 }),
                new Paragraph({ text: cvData.careerObjective })
            );
        }

        if (cvData.experience.length > 0) {
            children.push(new Paragraph({ text: 'WORK EXPERIENCE', heading: HeadingLevel.HEADING_2 }));
            cvData.experience.forEach((exp) => {
                children.push(
                    new Paragraph({
                        text: `${exp.title} - ${exp.company} (${exp.duration})`,
                        heading: HeadingLevel.HEADING_3,
                    })
                );
                exp.responsibilities.forEach((resp) => {
                    children.push(new Paragraph({ text: `• ${resp}` }));
                });
            });
        }

        if (cvData.education.length > 0) {
            children.push(new Paragraph({ text: 'EDUCATION', heading: HeadingLevel.HEADING_2 }));
            cvData.education.forEach((edu) => {
                children.push(
                    new Paragraph({
                        text: `${edu.degree} (${edu.passingYear})`,
                        heading: HeadingLevel.HEADING_3,
                    }),
                    new Paragraph({ text: `${edu.institution} | GPA: ${edu.result}` })
                );
            });
        }

        const doc = new Document({
            sections: [
                {
                    properties: {},
                    children,
                },
            ],
        });

        const blob = await Packer.toBlob(doc);
        saveAs(blob, `${personal.name.replace(/\s+/g, '_') || 'CV'}.docx`);
        await autoSaveToDrive('DOCX');
    };

    const handlePrint = async () => {
        // Save & auto-sync to Google Drive (non-blocking if disconnected)
        void autoSaveToDrive('Vector PDF');
        // Ensure web fonts finish loading so printed vector text matches preview
        try {
            await document.fonts.ready;
        } catch {
            // ignore
        }
        const prevTitle = document.title;
        const safeName = (cvData.personal.name || 'CV').trim().replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, '_');
        document.title = safeName || 'CV';
        const restoreTitle = () => {
            document.title = prevTitle;
            window.removeEventListener('afterprint', restoreTitle);
        };
        window.addEventListener('afterprint', restoreTitle);
        window.print();
        setTimeout(restoreTitle, 3000);
    };

    const handleExportImage = async (format: 'png' | 'jpeg') => {
        const element = document.getElementById('cv-render-page-1') || document.getElementById('cv-render-target');
        if (!element) return;
        const canvas = await captureCVElement(element, activeTemplate.colors.background, 2);
        const dataUrl = canvas.toDataURL(`image/${format}`, 0.95);
        const link = document.createElement('a');
        link.href = dataUrl;
        link.download = `${cvData.personal.name.replace(/\s+/g, '_') || 'CV'}.${format}`;
        link.click();
        await autoSaveToDrive(format.toUpperCase());
    };

    return (
        <div className="p-6 h-full overflow-y-auto">
            <div className="flex items-center justify-between mb-4 flex-wrap gap-3">
                <h2 className="text-xl font-bold gradient-text">Export & Download Options</h2>
            </div>

            {/* Google Drive Auto-Save Status */}
            <div className={`mb-5 p-3.5 rounded-xl border flex items-center justify-between gap-3 flex-wrap text-xs ${
                driveConnected
                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                    : 'bg-amber-500/10 border-amber-500/30 text-amber-200'
            }`}>
                <div className="flex items-center gap-2">
                    {syncingDrive ? <RefreshCw size={15} className="animate-spin shrink-0" /> : <HardDrive size={15} className="shrink-0" />}
                    <span>
                        {driveConnected
                            ? `Google Drive অটো-সেভ চালু (ফোল্ডার: "${driveCfg.folderName}") — Export করলেই আগের ফাইল রিপ্লেস করে আপডেট সেভ হবে।`
                            : 'Google Drive সংযুক্ত নয় — Connect করলে Export করার সময় একইসাথে Drive-এ অটো-সেভ ও আপডেট হবে।'}
                    </span>
                </div>
                {!driveConnected && (
                    <button
                        onClick={handleConnectDriveQuick}
                        disabled={syncingDrive}
                        className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold shrink-0 transition"
                    >
                        {driveCfg.clientId ? 'Connect Drive' : 'Drive সেটআপ করুন'}
                    </button>
                )}
            </div>

            {statusMsg && (
                <div className={`mb-5 px-4 py-3 rounded-xl text-xs font-medium flex items-center gap-2 border ${
                    statusMsg.type === 'success'
                        ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-200'
                        : 'bg-rose-500/15 border-rose-500/40 text-rose-200'
                }`}>
                    {statusMsg.type === 'success' ? <CheckCircle2 size={15} className="shrink-0" /> : <AlertCircle size={15} className="shrink-0" />}
                    <span>{statusMsg.text}</span>
                </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {/* Left: action cards */}
                <div className="flex flex-col gap-4">
                    <div
                        className="glass-card p-5 cursor-pointer border-emerald-500/50 bg-emerald-500/10 hover:border-emerald-400 hover:bg-emerald-500/15 transition-all flex items-center gap-4 shadow-lg"
                        onClick={handlePrint}
                    >
                        <div className="p-3 bg-emerald-500/20 text-emerald-300 rounded-lg">
                            <Printer size={28} />
                        </div>
                        <div className="flex-1">
                            <h3 className="font-semibold text-emerald-200 text-sm">Searchable / Selectable Text PDF ★</h3>
                            <p className="text-xs text-slate-300 mt-1">
                                আসল সিলেক্টেবল ও ATS-friendly টেক্সটসহ A4 PDF। প্রিন্ট ডায়ালগে <strong>Destination: Save as PDF</strong>, <strong>Paper size: A4</strong>, <strong>Margins: None</strong> ও <strong>Background graphics</strong> চালু রাখুন।
                            </p>
                        </div>
                        <ArrowRight size={16} className="text-emerald-400" />
                    </div>

                    <div
                        className="glass-card p-5 cursor-pointer hover:border-accent/40 hover:bg-slate-900/60 transition-all flex items-center gap-4"
                        onClick={handleExportPDF}
                    >
                        <div className="p-3 bg-red-500/10 text-red-400 rounded-lg">
                            <FileDown size={28} />
                        </div>
                        <div className="flex-1">
                            <h3 className="font-semibold text-slate-100 text-sm">Download Image-Based PDF (1-Click)</h3>
                            <p className="text-xs text-slate-400 mt-1">Direct download PDF snapshot. Looks identical, text is not selectable.</p>
                        </div>
                        <ArrowRight size={16} className="text-slate-500" />
                    </div>

                    <div
                        className="glass-card p-5 cursor-pointer hover:border-accent/40 hover:bg-slate-900/60 transition-all flex items-center gap-4"
                        onClick={handleExportDocx}
                    >
                        <div className="p-3 bg-blue-500/10 text-blue-400 rounded-lg">
                            <FileText size={28} />
                        </div>
                        <div className="flex-1">
                            <h3 className="font-semibold text-slate-100 text-sm">Download Editable DOCX</h3>
                            <p className="text-xs text-slate-400 mt-1">Generates Microsoft Word version. Fully customizable blocks.</p>
                        </div>
                        <ArrowRight size={16} className="text-slate-500" />
                    </div>

                    <div
                        className="glass-card p-5 cursor-pointer hover:border-accent/40 hover:bg-slate-900/60 transition-all flex items-center gap-4"
                        onClick={() => handleExportImage('png')}
                    >
                        <div className="p-3 bg-amber-500/10 text-amber-400 rounded-lg">
                            <ImageIcon size={28} />
                        </div>
                        <div className="flex-1">
                            <h3 className="font-semibold text-slate-100 text-sm">Save as PNG Image</h3>
                            <p className="text-xs text-slate-400 mt-1">Export high resolution image ideal for sharing on media.</p>
                        </div>
                        <ArrowRight size={16} className="text-slate-500" />
                    </div>
                </div>

                {/* Right: Live mini review */}
                <div className="glass-card p-6 flex flex-col items-center justify-center min-h-[300px]">
                    <h4 className="text-xs text-slate-400 font-bold uppercase tracking-wider mb-4">Export Alignment Target</h4>
                    <div className="relative overflow-hidden w-64 h-96 border border-white/10 rounded-lg bg-slate-900 flex items-center justify-center p-2">
                        <div style={{ transform: 'scale(0.3)', transformOrigin: 'top left', pointerEvents: 'none' }}>
                            <CVRenderer data={cvData} template={activeTemplate} id="mini-preview-target" />
                        </div>
                    </div>
                </div>
            </div>

            {downloading && (
                <div className="modal-overlay">
                    <div className="text-center">
                        <div className="animate-spin rounded-full h-12 w-12 border-t-2 border-b-2 border-accent mx-auto mb-4"></div>
                        <p className="text-slate-200">Executing High-Resolution Rendering Engine...</p>
                    </div>
                </div>
            )}
        </div>
    );
};

export default ExportPanel;
