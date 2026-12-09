import type { OptionKey, SubjectId } from '../types/exam.ts';

export interface ExtractedQuestionDraft {
  tempId: string;
  numberHint: number;
  subject: SubjectId;
  topic: string;
  stem: string;
  optionA: string;
  optionB: string;
  optionC: string;
  optionD: string;
  correctAnswer: OptionKey;
  hasExplicitKey: boolean;
  explanation: string;
  sourceType: 'pdf' | 'word';
}

function cleanLine(text: string): string {
  return text.replace(/\r/g, '').replace(/\u00a0/g, ' ').trim();
}

function extractTrailingAnswerKeyMap(rawText: string): Map<number, OptionKey> {
  const keyMap = new Map<number, OptionKey>();
  const keySectionMatch = rawText.match(/(?:kunci\s*jawaban|answer\s*key)[\s\S]*/i);
  const scope = keySectionMatch ? keySectionMatch[0] : '';
  if (!scope) return keyMap;

  const entryRegex = /(?:^|[\s,;])(\d{1,3})\s*[.)\-:]\s*([ABCD])\b/gim;
  let match: RegExpExecArray | null;
  while ((match = entryRegex.exec(scope)) !== null) {
    const num = Number(match[1]);
    const key = match[2].toUpperCase() as OptionKey;
    if (num > 0 && ['A', 'B', 'C', 'D'].includes(key)) {
      keyMap.set(num, key);
    }
  }
  return keyMap;
}

function splitInlineOptions(line: string): Partial<Record<OptionKey, string>> | null {
  // Detects lines like "A. 4°C  B. 8°C  C. 12°C  D. 16°C"
  const optionTokens = Array.from(
    line.matchAll(/(?:^|\s)([ABCD])\s*[.)]\s+([\s\S]*?)(?=(?:\s+[ABCD]\s*[.)]\s+)|$)/g)
  );
  if (optionTokens.length < 2) return null;

  const found: Partial<Record<OptionKey, string>> = {};
  for (const m of optionTokens) {
    const k = m[1].toUpperCase() as OptionKey;
    const val = m[2].trim();
    if (val) {
      found[k] = val;
    }
  }
  return Object.keys(found).length >= 2 ? found : null;
}

export function parseMultipleChoiceQuestionsFromText(
  rawText: string,
  subject: SubjectId,
  sourceType: 'pdf' | 'word' = 'word',
  defaultTopic = 'Tambahan'
): ExtractedQuestionDraft[] {
  const normalized = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const trailingKeyMap = extractTrailingAnswerKeyMap(normalized);

  // Stop scanning questions once an explicit trailing answer key section starts
  const bodyWithoutTrailingKeys = normalized.replace(
    /\n\s*(?:kunci\s*jawaban|answer\s*key)\s*(?:kelas|\(|:|\n)[\s\S]*$/i,
    ''
  );

  const lines = bodyWithoutTrailingKeys.split('\n').map(cleanLine);

  interface RawBlock {
    numberHint: number;
    stemLines: string[];
    options: Partial<Record<OptionKey, string>>;
    currentOption: OptionKey | null;
    explicitKey: OptionKey | null;
    explanationLines: string[];
    readingExplanation: boolean;
  }

  const blocks: RawBlock[] = [];
  let current: RawBlock | null = null;

  const pushCurrent = () => {
    if (current) {
      blocks.push(current);
      current = null;
    }
  };

  for (const line of lines) {
    if (!line) continue;

    // Match question start: "1. ...", "1) ...", "17.Nama...", "No. 1 ...", "Soal 1: ..."
    const qStart = line.match(
      /^(?:(?:no\.?|soal)\s*)?(\d{1,3})\s*[.)\-:](?:\s+|(?=[A-Za-z\u00C0-\u024F"'(\[]))(.+)$/i
    );
    if (qStart) {
      const qNum = Number(qStart[1]);
      const rest = qStart[2].trim();
      // Guard against numbered options or standalone numbers inside answer keys
      if (qNum >= 1 && qNum <= 500 && rest.length >= 3) {
        pushCurrent();
        current = {
          numberHint: qNum,
          stemLines: [rest],
          options: {},
          currentOption: null,
          explicitKey: null,
          explanationLines: [],
          readingExplanation: false,
        };
        continue;
      }
    }

    if (!current) continue;

    // Match inline key line: "Kunci: B" / "Jawaban: A" / "Kunci Jawaban: C"
    const keyMatch = line.match(
      /^(?:kunci(?:\s*jawaban)?|jawaban(?:\s*benar)?)\s*[:=]\s*\(?([ABCD])\)?\b/i
    );
    if (keyMatch) {
      current.explicitKey = keyMatch[1].toUpperCase() as OptionKey;
      current.currentOption = null;
      current.readingExplanation = false;
      continue;
    }

    // Match explanation line: "Pembahasan: ..."
    const expMatch = line.match(/^(?:pembahasan|penjelasan)\s*[:=]\s*(.+)$/i);
    if (expMatch) {
      current.explanationLines.push(expMatch[1].trim());
      current.currentOption = null;
      current.readingExplanation = true;
      continue;
    }

    // Match multiple inline options on a single line ("A. ... B. ... C. ... D. ...")
    const inlineOpts = splitInlineOptions(line);
    if (inlineOpts) {
      for (const [k, v] of Object.entries(inlineOpts)) {
        if (v) current.options[k as OptionKey] = v;
      }
      current.currentOption = null;
      current.readingExplanation = false;
      continue;
    }

    // Match single option line: "A. ...", "A) ...", "(A) ...", "- A. ..."
    const optMatch = line.match(/^(?:[-•]\s*)?\(?([ABCD])\)?\s*[.)]\s+(.+)$/i);
    if (optMatch) {
      const optKey = optMatch[1].toUpperCase() as OptionKey;
      current.options[optKey] = optMatch[2].trim();
      current.currentOption = optKey;
      current.readingExplanation = false;
      continue;
    }

    // Continuation line
    if (current.readingExplanation) {
      current.explanationLines.push(line);
    } else if (current.currentOption) {
      current.options[current.currentOption] = `${current.options[current.currentOption]} ${line}`.trim();
    } else {
      current.stemLines.push(line);
    }
  }

  pushCurrent();

  const results: ExtractedQuestionDraft[] = [];
  for (let i = 0; i < blocks.length; i += 1) {
    const b = blocks[i];
    const stem = b.stemLines.join('\n').trim();
    const optionA = (b.options.A || '').trim();
    const optionB = (b.options.B || '').trim();
    const optionC = (b.options.C || '').trim();
    const optionD = (b.options.D || '').trim();

    if (!stem || !optionA || !optionB || !optionC || !optionD) {
      continue;
    }

    const mappedKey = b.explicitKey || trailingKeyMap.get(b.numberHint) || null;
    results.push({
      tempId: `draft-${i + 1}-${b.numberHint}`,
      numberHint: b.numberHint,
      subject,
      topic: defaultTopic.trim() || 'Tambahan',
      stem,
      optionA,
      optionB,
      optionC,
      optionD,
      correctAnswer: mappedKey || 'A',
      hasExplicitKey: Boolean(mappedKey),
      explanation: b.explanationLines.join(' ').trim(),
      sourceType,
    });
  }

  return results;
}
