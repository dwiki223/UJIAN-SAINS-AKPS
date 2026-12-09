export type SubjectId = 'matematika' | 'ipa' | 'ips';

export type OptionKey = 'A' | 'B' | 'C' | 'D';

export interface QuestionOption {
  key: OptionKey;
  text: string;
}

export interface Question {
  id: string;
  number: number;
  subject: SubjectId;
  topic: string;
  stem: string;
  options: QuestionOption[];
  correctAnswer: OptionKey;
  explanation?: string;
  sourceType?: 'builtin' | 'manual' | 'pdf' | 'word';
}

export interface PublicQuestion {
  id: string;
  number: number;
  subject: SubjectId;
  topic: string;
  stem: string;
  options: QuestionOption[];
}

export interface SubjectMeta {
  id: SubjectId;
  name: string;
  subtitle: string;
  description: string;
  questionCount: number;
  durationMinutes: number;
  passingScore: number;
  sourceLabel: string;
}

export interface StudentIdentity {
  nis: string;
  name: string;
  className: string;
  token: string;
  allowedSubject?: SubjectId | 'semua';
}

export type ViolationType =
  | 'fullscreen_exit'
  | 'tab_switch'
  | 'window_blur'
  | 'copy_attempt'
  | 'context_menu'
  | 'shortcut_blocked';

export interface ViolationEvent {
  id: string;
  type: ViolationType;
  label: string;
  timestamp: string;
}

export interface ExamReviewItem {
  questionId: string;
  number: number;
  stem: string;
  options: QuestionOption[];
  studentAnswer: OptionKey | null;
  correctAnswer: OptionKey;
  isCorrect: boolean;
  explanation?: string;
}

export interface ExamSubmission {
  id: string;
  nis: string;
  studentName: string;
  className: string;
  token: string;
  subject: SubjectId;
  subjectName: string;
  score: number;
  correctCount: number;
  wrongCount: number;
  unansweredCount: number;
  totalQuestions: number;
  passed: boolean;
  predicate: string;
  durationSeconds: number;
  violationCount: number;
  violations: ViolationEvent[];
  autoSubmittedByLock: boolean;
  submittedAt: string;
  answers: Record<string, OptionKey>;
  review: ExamReviewItem[];
}
