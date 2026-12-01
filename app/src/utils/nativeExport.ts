import { registerPlugin } from '@capacitor/core';

export interface ExportFilePayload {
  filename: string;
  base64: string;
  mimeType?: string;
}

export interface SaveBatchPublicResult {
  savedToPublicFolder: boolean;
  displayPath?: string;
  count?: number;
  error?: string;
}

export interface ExportFilesPlugin {
  saveBatchToPublicFolder(options: {
    subDir?: string;
    files: ExportFilePayload[];
  }): Promise<SaveBatchPublicResult>;
}

export const ExportFiles = registerPlugin<ExportFilesPlugin>('ExportFiles');
