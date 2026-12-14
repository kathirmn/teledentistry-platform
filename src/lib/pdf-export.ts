import type { ChatMessage, FreezeFramePayload, Participant } from './webrtc-types';
import { CaseDetails, formatDuration } from './persistence/case-details';
import { renderAnnotatedImageToDataUrl } from './annotation-render';
import { aggregateOdontogram, orderedFindings } from './dental-constants';

export type PdfParticipant = Pick<Participant, 'name' | 'role'> & Partial<Participant>;

export interface ExportCasePdfInput {
  roomId: string;
  caseDetails: CaseDetails;
  snapshots: FreezeFramePayload[];
  chatMessages?: ChatMessage[];
  participants: PdfParticipant[];
  sessionStartedAt: number;
  sessionEndedAt?: number;
  /** Include the chat transcript appendix (default true when messages exist). */
  includeChat?: boolean;
  onProgress?: (done: number, total: number) => void;
}

export interface ExportCasePdfResult {
  fileName: string;
  bytes: Uint8Array;
}

const yieldToMain = () => new Promise<void>((r) => setTimeout(r, 0));

/** Strips characters the built-in Helvetica (WinAnsi) font cannot encode. */
function pdfSafe(s: string): string {
  return s.replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF–—‘’“”•…]/g, '?');
}

export async function exportCasePdf(input: ExportCasePdfInput): Promise<ExportCasePdfResult> {
  const { roomId, caseDetails: d, snapshots, participants, sessionStartedAt } = input;
  const chat = input.chatMessages ?? [];
  const endedAt = input.sessionEndedAt ?? Date.now();

  const { jsPDF } = await import('jspdf');
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const margin = 15;
  const contentW = pageW - margin * 2;
  const bottom = pageH - 16;
  let y = margin;

  const ensure = (needed: number) => {
    if (y + needed > bottom) {
      doc.addPage();
      y = margin;
    }
  };
  const heading = (text: string) => {
    ensure(14);
    doc.setTextColor(15, 23, 42);
    doc.setFontSize(11);
    doc.setFont('helvetica', 'bold');
    doc.text(pdfSafe(text), margin, y);
    y += 6;
  };
  const paragraph = (label: string, text: string) => {
    ensure(14);
    doc.setFontSize(9);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(15, 23, 42);
    doc.text(pdfSafe(label), margin, y);
    y += 4.5;
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(51, 65, 85);
    const lines: string[] = doc.splitTextToSize(pdfSafe(text.trim() || 'Not recorded'), contentW);
    for (const line of lines) {
      ensure(5);
      doc.text(line, margin, y);
      y += 4.6;
    }
    y += 2.5;
  };

  // Header banner
  doc.setFillColor(11, 17, 32);
  doc.rect(0, 0, pageW, 28, 'F');
  let titleX = margin;
  if (typeof window !== 'undefined' && typeof fetch === 'function') {
    try {
      const res = await fetch('/brand/dentavision-mark-dark.png');
      if (res.ok) {
        const buf = await res.arrayBuffer();
        const bytes = new Uint8Array(buf);
        let bin = '';
        for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
        const dataUrl = `data:image/png;base64,${btoa(bin)}`;
        doc.addImage(dataUrl, 'PNG', margin, 6, 15, 15);
        titleX = margin + 19;
      }
    } catch {
      // ignore logo fetch failure in offline/test environments
    }
  }
  doc.setTextColor(255, 255, 255);
  doc.setFontSize(15);
  doc.setFont('helvetica', 'bold');
  doc.text('DENTAVISION  |  CLINICAL CONSULTATION SUMMARY', titleX, 14);
  doc.setFontSize(9);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(6, 182, 212);
  doc.text(pdfSafe(`SESSION ID: ${roomId}  |  GENERATED: ${new Date().toLocaleString()}`), titleX, 21.5);
  y = 36;

  // Session metadata
  const juniors = participants.filter((p) => p.role === 'junior-dentist').map((p) => p.name);
  const seniors = participants.filter((p) => p.role === 'senior-doctor').map((p) => p.name);
  const meta: Array<[string, string]> = [
    ['Clinic / Unit', d.clinicName || 'Not recorded'],
    ['Patient case ref (pseudonym)', d.patientAlias || 'Not recorded'],
    ['Junior clinician', juniors.join(', ') || 'Not recorded'],
    ['Senior specialist(s)', seniors.join(', ') || 'Not recorded'],
    ['Session start', new Date(sessionStartedAt).toLocaleString()],
    ['Session end', new Date(endedAt).toLocaleString()],
    ['Duration', formatDuration(endedAt - sessionStartedAt)],
    ['Snapshots / chat messages', `${snapshots.length} / ${chat.length}`],
  ];
  const boxH = 8 + Math.ceil(meta.length / 2) * 7 + 2;
  doc.setDrawColor(226, 232, 240);
  doc.setFillColor(248, 250, 252);
  doc.roundedRect(margin, y, contentW, boxH, 2, 2, 'FD');
  doc.setFontSize(10);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(15, 23, 42);
  doc.text('Clinical Session Metadata', margin + 5, y + 6.5);
  doc.setFontSize(8.5);
  meta.forEach(([k, v], i) => {
    const cx = margin + 5 + (i % 2) * (contentW / 2);
    const cy = y + 14 + Math.floor(i / 2) * 7;
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(71, 85, 105);
    doc.text(pdfSafe(`${k}:`), cx, cy);
    doc.setFont('helvetica', 'normal');
    const lines: string[] = doc.splitTextToSize(pdfSafe(v), contentW / 2 - 12 - doc.getTextWidth(`${k}: `));
    doc.text(lines[0] ?? '', cx + doc.getTextWidth(`${k}: `) + 1, cy);
  });
  y += boxH + 8;

  // Structured clinical fields
  heading('Clinical Documentation');
  paragraph('Chief Complaint', d.chiefComplaint);
  paragraph('Provisional Diagnosis', d.provisionalDiagnosis);
  paragraph('Recommended Treatment Plan', d.treatmentPlan);
  paragraph('Prescribed Follow-up', d.followUp);
  if (d.notes.trim()) paragraph('Additional Notes', d.notes);

  // Odontogram findings table
  const summary = aggregateOdontogram(snapshots);
  const findings = orderedFindings(summary);
  heading('Odontogram Summary (all snapshots)');
  if (findings.length === 0) {
    doc.setFontSize(9);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(100, 116, 139);
    doc.text('No tooth badges were placed during this session.', margin, y);
    y += 7;
  } else {
    ensure(8);
    doc.setFillColor(241, 245, 249);
    doc.rect(margin, y - 4, contentW, 6.5, 'F');
    doc.setFontSize(8.5);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(15, 23, 42);
    doc.text('FDI', margin + 2, y);
    doc.text('Univ.', margin + 16, y);
    doc.text('Tooth', margin + 32, y);
    doc.text('Findings', margin + 95, y);
    y += 5.5;
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(51, 65, 85);
    for (const f of findings) {
      const text = f.conditions.map((c) => `${c.label}${c.count > 1 ? ` x${c.count}` : ''}`).join('; ');
      const lines: string[] = doc.splitTextToSize(pdfSafe(text), contentW - 97);
      ensure(lines.length * 4.4 + 2);
      doc.text(f.tooth.fdi, margin + 2, y);
      doc.text(`#${f.tooth.universal}`, margin + 16, y);
      doc.text(pdfSafe(f.tooth.name), margin + 32, y);
      lines.forEach((ln, i) => doc.text(ln, margin + 95, y + i * 4.4));
      y += Math.max(1, lines.length) * 4.4 + 1.2;
    }
    y += 4;
  }

  // Annotated plates
  if (snapshots.length > 0) {
    heading(`Documented Snapshots (${snapshots.length})`);
    const colW = (contentW - 8) / 2;
    const boxImgH = 62;
    const total = snapshots.length;
    for (let i = 0; i < total; i += 2) {
      ensure(boxImgH + 16);
      for (let j = 0; j < 2 && i + j < total; j++) {
        const snap = snapshots[i + j];
        const x = margin + j * (colW + 8);
        try {
          const dataUrl = await renderAnnotatedImageToDataUrl(snap, { maxDimension: 1600, quality: 0.85, showAuthors: false });
          const ratio = (snap.originalWidth || 16) / (snap.originalHeight || 9);
          let w = colW;
          let h = w / ratio;
          if (h > boxImgH) {
            h = boxImgH;
            w = h * ratio;
          }
          doc.addImage(dataUrl, 'JPEG', x + (colW - w) / 2, y + (boxImgH - h) / 2, w, h);
        } catch (err) {
          console.warn('Could not embed snapshot image in PDF', err);
          doc.setFontSize(8);
          doc.setTextColor(148, 163, 184);
          doc.text('Image unavailable', x + 4, y + 8);
        }
        doc.setDrawColor(203, 213, 225);
        doc.rect(x, y, colW, boxImgH);
        doc.setFontSize(8);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(15, 23, 42);
        const badges = snap.annotations?.badges ?? [];
        const caption = `Plate ${i + j + 1}: ${snap.feedType.toUpperCase()}${
          badges.length ? ` - ${badges.map((b) => `${b.toothNumber} (${b.conditionTag || 'flag'})`).join(', ')}` : ''
        }`;
        const capLines: string[] = doc.splitTextToSize(pdfSafe(caption), colW);
        doc.text(capLines.slice(0, 2), x, y + boxImgH + 4);
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(100, 116, 139);
        doc.text(`Captured ${new Date(snap.timestamp).toLocaleTimeString()}`, x, y + boxImgH + 4 + Math.min(2, capLines.length) * 3.6);
        input.onProgress?.(i + j + 1, total);
        await yieldToMain();
      }
      y += boxImgH + 16;
    }
  }

  // Chat transcript appendix
  if (chat.length > 0 && input.includeChat !== false) {
    doc.addPage();
    y = margin;
    heading('Appendix: In-Call Chat Transcript');
    doc.setFontSize(8);
    let n = 0;
    for (const msg of chat) {
      const head = `[${new Date(msg.timestamp).toLocaleTimeString()}] ${msg.senderName} (${msg.senderRole}): `;
      const lines: string[] = doc.splitTextToSize(pdfSafe(head + msg.text), contentW);
      ensure(lines.length * 4 + 1);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(51, 65, 85);
      doc.text(lines, margin, y);
      y += lines.length * 4 + 1;
      if (++n % 40 === 0) await yieldToMain();
    }
  }

  // Footer + page numbers
  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    doc.setFontSize(7.5);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(120, 134, 154);
    doc.text('Generated locally - no cloud storage. Confidential clinical documentation; not a standalone final diagnostic report.', margin, pageH - 7);
    doc.text(`Page ${p} of ${pages}`, pageW - margin, pageH - 7, { align: 'right' });
  }
  await yieldToMain();

  const fileName = `Dentavision_Case_${roomId}_${new Date(endedAt).toISOString().slice(0, 10)}.pdf`;
  const bytes = new Uint8Array(doc.output('arraybuffer'));
  return { fileName, bytes };
}

/** Triggers a browser download for the exported bytes. */
export function downloadBytes(fileName: string, bytes: Uint8Array, mime = 'application/pdf'): void {
  const blob = new Blob([bytes as BlobPart], { type: mime });
  downloadBlob(fileName, blob);
}

export function downloadBlob(fileName: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
