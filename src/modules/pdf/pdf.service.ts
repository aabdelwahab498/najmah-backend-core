// backend-core/src/modules/pdf/pdf.service.ts
import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SupabaseService } from '../../supabase/supabase.service.js';
import { PDFDocument, rgb, StandardFonts } from 'pdf-lib';

export interface PdfExportMetadata {
  title?: string;
  childName?: string;
  language?: string;
  createdAt?: string;
  coverImageUrl?: string | null;
}

/**
 * Service that generates a PDF for a story using pdf-lib.
 * Includes Cover Page, Page Numbers, Story Text, Illustrations, and Najmah Branding Footer.
 */
@Injectable()
export class PdfExportService {
  private readonly logger = new Logger(PdfExportService.name);

  constructor(
    private readonly supabaseService: SupabaseService,
    @Optional() private readonly configService?: ConfigService,
  ) {}

  /**
   * Generates a raw PDF document buffer for a story using pdf-lib.
   * Renders the cover page, all story pages with text and illustrations, and branding.
   */
  async generatePdfBytes(
    storyId: string,
    pages: Array<{ pageNumber: number; text: string; imageUrl?: string | null }>,
    metadata?: PdfExportMetadata,
  ): Promise<Uint8Array> {
    const pdfDoc = await PDFDocument.create();
    const helvetica = await pdfDoc.embedFont(StandardFonts.Helvetica);
    const helveticaBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

    const title = metadata?.title || 'Story';
    const childName = metadata?.childName || 'Little Star';
    const language = (metadata?.language || 'en').toUpperCase();
    const dateStr = metadata?.createdAt
      ? new Date(metadata.createdAt).toLocaleDateString()
      : new Date().toLocaleDateString();

    // 1. Cover Page
    const coverPage = pdfDoc.addPage([595.28, 841.89]);
    const { width, height } = coverPage.getSize();
    const margin = 50;

    coverPage.drawText(title, {
      x: margin,
      y: height - 120,
      size: 24,
      font: helveticaBold,
      color: rgb(0.1, 0.2, 0.5),
    });

    coverPage.drawText(`Created for: ${childName}`, {
      x: margin,
      y: height - 155,
      size: 15,
      font: helveticaBold,
      color: rgb(0.3, 0.3, 0.3),
    });

    coverPage.drawText(`Language: ${language}  |  Date: ${dateStr}`, {
      x: margin,
      y: height - 180,
      size: 11,
      font: helvetica,
      color: rgb(0.5, 0.5, 0.5),
    });

    const coverImage = metadata?.coverImageUrl || pages[0]?.imageUrl;
    if (coverImage) {
      try {
        const response = await fetch(coverImage);
        if (response.ok) {
          const imageBuffer = await response.arrayBuffer();
          const embeddedImage = await this.embedImageFromBuffer(pdfDoc, imageBuffer, coverImage);
          const maxW = width - 2 * margin;
          const maxH = 380;
          const scale = Math.min(maxW / embeddedImage.width, maxH / embeddedImage.height, 1);
          const drawW = embeddedImage.width * scale;
          const drawH = embeddedImage.height * scale;

          coverPage.drawImage(embeddedImage, {
            x: (width - drawW) / 2,
            y: height - 210 - drawH,
            width: drawW,
            height: drawH,
          });
        }
      } catch (err) {
        this.logger.warn(`Failed to embed cover image: ${err}`);
      }
    }

    // Najmah Branding Footer
    coverPage.drawText('Najmah AI Story Platform', {
      x: margin,
      y: margin,
      size: 10,
      font: helveticaBold,
      color: rgb(0.4, 0.4, 0.6),
    });

    // 2. Story Pages
    const totalPages = pages.length;
    for (let i = 0; i < totalPages; i++) {
      const pageData = pages[i];
      const pdfPage = pdfDoc.addPage([595.28, 841.89]);
      let cursorY = height - margin;

      // Header: Page number & Title
      pdfPage.drawText(title, {
        x: margin,
        y: cursorY,
        size: 10,
        font: helveticaBold,
        color: rgb(0.5, 0.5, 0.5),
      });

      pdfPage.drawText(`Page ${pageData.pageNumber} of ${totalPages}`, {
        x: width - margin - 80,
        y: cursorY,
        size: 10,
        font: helvetica,
        color: rgb(0.5, 0.5, 0.5),
      });

      cursorY -= 30;

      // Page Illustration
      if (pageData.imageUrl) {
        try {
          const response = await fetch(pageData.imageUrl);
          if (response.ok) {
            const imageBuffer = await response.arrayBuffer();
            const embeddedImage = await this.embedImageFromBuffer(pdfDoc, imageBuffer, pageData.imageUrl);
            const maxW = width - 2 * margin;
            const maxH = 320;
            const scale = Math.min(maxW / embeddedImage.width, maxH / embeddedImage.height, 1);
            const drawW = embeddedImage.width * scale;
            const drawH = embeddedImage.height * scale;

            pdfPage.drawImage(embeddedImage, {
              x: (width - drawW) / 2,
              y: cursorY - drawH,
              width: drawW,
              height: drawH,
            });
            cursorY -= drawH + 20;
          }
        } catch (err) {
          this.logger.warn(`Failed to embed page image ${pageData.pageNumber}: ${err}`);
        }
      }

      // Story Text
      const textLines = this.wrapText(pageData.text, 75);
      for (const line of textLines) {
        if (cursorY < margin + 30) break;
        pdfPage.drawText(line, {
          x: margin,
          y: cursorY,
          size: 11,
          font: helvetica,
          color: rgb(0.1, 0.1, 0.1),
        });
        cursorY -= 16;
      }

      // Footer
      pdfPage.drawText('Najmah AI Story Platform', {
        x: margin,
        y: margin,
        size: 9,
        font: helveticaBold,
        color: rgb(0.4, 0.4, 0.6),
      });
    }

    return await pdfDoc.save();
  }

  /** Generate PDF, upload to Supabase Storage, and return signed URL + storage filePath */
  async exportStoryPdfDetailed(
    storyId: string,
    pages: Array<{ pageNumber: number; text: string; imageUrl?: string | null }>,
    metadata?: PdfExportMetadata,
    userId?: string,
  ): Promise<{ signedUrl: string; filePath: string }> {
    // Capture the caller-scoped Supabase client before asynchronous PDF rendering.
    // Reuse the same authenticated client for Storage operations.


    const supabase = this.supabaseService.getUserClient();
    const pdfBytes = await this.generatePdfBytes(storyId, pages, metadata);



    // 3. Upload to Supabase Storage
    const bucket =
      this.configService?.get<string>('EXPORTS_BUCKET') ?? 'story-exports';

    // Canonical object path: <userId>/<storyId>/<timestamp>.pdf
    // Ensures folder 1 is auth.uid() so Supabase Storage RLS policy passes:
    // auth.uid()::text = (storage.foldername(name))[1]
    const folderPath = userId ? `${userId}/${storyId}` : `${storyId}`;
    const filePath = `${folderPath}/${Date.now()}.pdf`;

    const { error: uploadError } = await supabase.storage
      .from(bucket)
      .upload(filePath, pdfBytes, {
        contentType: 'application/pdf',
        upsert: false,
      });

    if (uploadError) {
      this.logger.error('PDF upload failed', uploadError);
      throw new Error('Failed to upload PDF');
    }

    const { data: signedUrlData, error: signError } = await supabase.storage
      .from(bucket)
      .createSignedUrl(filePath, 60 * 60 * 24);

    if (signError || !signedUrlData?.signedUrl) {
      this.logger.error('Signed URL generation failed', signError);
      throw new Error('Failed to generate PDF download URL');
    }

    return { signedUrl: signedUrlData.signedUrl, filePath };
  }

  /** Generate PDF and upload; returns signed download URL */
  async exportStoryPdf(
    storyId: string,
    pages: Array<{ pageNumber: number; text: string; imageUrl?: string | null }>,
    metadata?: PdfExportMetadata,
    userId?: string,
  ): Promise<string> {
    const result = await this.exportStoryPdfDetailed(
      storyId,
      pages,
      metadata,
      userId,
    );
    return result.signedUrl;
  }

  private async embedImageFromBuffer(
    pdfDoc: PDFDocument,
    imageBuffer: ArrayBuffer,
    sourceUrl?: string | null,
  ) {
    const bytes = new Uint8Array(imageBuffer);
    const isPng =
      bytes.length >= 8 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47;

    if (isPng || (sourceUrl && sourceUrl.toLowerCase().includes('.png'))) {
      try {
        return await pdfDoc.embedPng(imageBuffer);
      } catch {
        return await pdfDoc.embedJpg(imageBuffer);
      }
    } else {
      try {
        return await pdfDoc.embedJpg(imageBuffer);
      } catch {
        return await pdfDoc.embedPng(imageBuffer);
      }
    }
  }

  private wrapText(text: string, maxCharsPerLine = 75): string[] {
    const words = text.split(/\s+/);
    const lines: string[] = [];
    let currentLine = '';

    for (const word of words) {
      if ((currentLine + ' ' + word).trim().length <= maxCharsPerLine) {
        currentLine = (currentLine + ' ' + word).trim();
      } else {
        if (currentLine) lines.push(currentLine);
        currentLine = word;
      }
    }
    if (currentLine) lines.push(currentLine);
    return lines;
  }
}
