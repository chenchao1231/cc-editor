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
  private untrackedDirty = false;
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
   * Marks an external non-undoable change as dirtying the document until a save commits it.
   * Prefer proper Command subclasses for all design mutations so Undo restores clean state accurately.
   */
  public markDirty(): number {
    this.assertEditable();
    this.tokenSeq += 1;
    this.currentToken = this.tokenSeq;
    this.untrackedDirty = true;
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
      // Shift oldest command out AND advance baselineToken to the state AFTER that evicted command.
      // Because the pre-eviction state is no longer reachable via Undo, savedToken remains stale if older!
      const evicted = this.undoStack.shift()!;
      this.baselineToken = evicted.tokenAfter;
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
   * If edits continued while an async save was in flight, currentToken !== savedToken keeps dirty=true.
   */
  markSaved(token?: number): void {
    const resolved = token ?? this.currentToken;
    this.savedToken = resolved;
    if (resolved === this.currentToken) {
      this.untrackedDirty = false;
    }
    this.emit();
  }

  clear(): void {
    this.undoStack = [];
    this.redoStack = [];
    this.tokenSeq += 1;
    this.baselineToken = this.tokenSeq;
    this.currentToken = this.tokenSeq;
    this.savedToken = this.currentToken;
    this.untrackedDirty = false;
    this.emit();
  }

  getSummary(): HistorySummary {
    const top = this.undoStack[this.undoStack.length - 1];
    return {
      undoCount: this.undoStack.length,
      redoCount: this.redoStack.length,
      lastAction: top ? top.command.label : null,
      dirty: this.untrackedDirty || this.currentToken !== this.savedToken,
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
