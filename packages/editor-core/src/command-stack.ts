import { deepClone } from '@cc-editor/core';
import type { ProjectDocument } from '@cc-editor/project-model';
import type { Command } from './commands';

export interface HistorySummary {
  undoCount: number;
  redoCount: number;
  lastAction: string | null;
  dirty: boolean;
  previewLocked: boolean;
  currentToken: number;
}

interface HistoryEntry {
  command: Command;
  /** Unique token assigned to the document state AFTER executing this command. */
  tokenAfter: number;
}

export class CommandStack {
  private undoStack: HistoryEntry[] = [];
  private redoStack: HistoryEntry[] = [];
  private tokenSeq = 1;
  private baselineToken = 1;
  private currentToken = 1;
  private savedToken = 1;
  private previewLocked = false;
  private listeners = new Set<(summary: HistorySummary) => void>();

  constructor(private readonly maxSize = 200) {}

  public setPreviewLocked(locked: boolean): void {
    this.previewLocked = locked;
    this.emit();
  }

  public isPreviewLocked(): boolean {
    return this.previewLocked;
  }

  public getCurrentToken(): number {
    return this.currentToken;
  }

  /**
   * Marks an external non-undoable change (e.g. direct source sync) as dirtying the document.
   */
  public markDirty(): number {
    this.assertEditable();
    this.tokenSeq += 1;
    this.currentToken = this.tokenSeq;
    this.emit();
    return this.currentToken;
  }

  execute(doc: ProjectDocument, command: Command): number {
    this.assertEditable();
    command.execute(doc);
    this.tokenSeq += 1;
    const tokenAfter = this.tokenSeq;
    this.undoStack.push({ command, tokenAfter });
    if (this.undoStack.length > this.maxSize) {
      this.undoStack.shift();
    }
    this.currentToken = tokenAfter;
    this.redoStack = [];
    this.emit();
    return tokenAfter;
  }

  undo(doc: ProjectDocument): Command | null {
    this.assertEditable();
    const entry = this.undoStack.pop();
    if (!entry) return null;
    entry.command.undo(doc);
    this.redoStack.push(entry);
    // Restore exact token of the previous state (or 1 if stack is empty before any branch)
    const prev = this.undoStack[this.undoStack.length - 1];
    this.currentToken = prev ? prev.tokenAfter : this.baselineToken;
    this.emit();
    return entry.command;
  }

  redo(doc: ProjectDocument): Command | null {
    this.assertEditable();
    const entry = this.redoStack.pop();
    if (!entry) return null;
    entry.command.execute(doc);
    this.undoStack.push(entry);
    this.currentToken = entry.tokenAfter;
    this.emit();
    return entry.command;
  }

  /**
   * Marks a SPECIFIC snapshot token as saved.
   * If the user continued editing while an async save was in flight,
   * currentToken will differ from savedToken, keeping dirty=true accurately!
   */
  markSaved(token?: number): void {
    this.savedToken = token ?? this.currentToken;
    this.emit();
  }

  clear(): void {
    this.undoStack = [];
    this.redoStack = [];
    this.tokenSeq += 1;
    this.baselineToken = this.tokenSeq;
    this.currentToken = this.tokenSeq;
    this.savedToken = this.currentToken;
    this.emit();
  }

  getSummary(): HistorySummary {
    const top = this.undoStack[this.undoStack.length - 1];
    return {
      undoCount: this.undoStack.length,
      redoCount: this.redoStack.length,
      lastAction: top ? top.command.label : null,
      dirty: this.currentToken !== this.savedToken,
      previewLocked: this.previewLocked,
      currentToken: this.currentToken
    };
  }

  onChange(listener: (summary: HistorySummary) => void): () => void {
    this.listeners.add(listener);
    listener(this.getSummary());
    return () => {
      this.listeners.delete(listener);
    };
  }

  createDesignSnapshot(doc: ProjectDocument): ProjectDocument {
    return deepClone(doc);
  }

  private assertEditable(): void {
    if (this.previewLocked) {
      throw new Error('预览模式下禁止提交、撤销或重做设计变更');
    }
  }

  private emit(): void {
    const summary = this.getSummary();
    for (const listener of this.listeners) {
      listener(summary);
    }
  }
}
