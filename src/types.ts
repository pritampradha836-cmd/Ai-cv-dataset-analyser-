export interface ReportInsight {
  title: string;
  detail: string;
  metric?: string;
  value?: string;
}

export interface ChartPlotArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ChartDataPoint {
  kind: 'rect' | 'point' | 'wedge' | 'cell';
  /** Normalized [0..1] anchor coordinates relative to the rendered chart image. */
  x: number;
  y: number;
  /** Optional normalized bounding box for bars and heatmap cells. */
  bx?: number;
  by?: number;
  bw?: number;
  bh?: number;
  /** Optional normalized polar geometry for pie wedges. */
  cx?: number;
  cy?: number;
  rx?: number;
  ry?: number;
  startAngle?: number;
  endAngle?: number;
  label: string;
  value: string;
  rawValue?: number | null;
  series?: string;
  xLabel?: string;
  yLabel?: string;
  rowLabel?: string;
  colLabel?: string;
  percent?: number;
  color?: string;
  extra?: Record<string, string | number | null>;
}

export interface ChartInteractiveMetadata {
  type: string;
  xLabel?: string;
  yLabel?: string;
  series?: string[];
  plotArea?: ChartPlotArea;
  points: ChartDataPoint[];
  coordinateMode?: 'exact' | 'inferred';
}

export interface ReportChart {
  title: string;
  file: string;
  caption?: string;
  type?: string;
  /** Base64 data URL or server path injected by the server after extracting the PNG from the sandbox. */
  image?: string;
  /** Exact or inferred interactive hover/tooltip metadata for inspecting data points. */
  interactive?: ChartInteractiveMetadata;
}

export interface ReportTable {
  title: string;
  columns: string[];
  rows: Array<Array<string | number | null>>;
  caption?: string;
}

export interface AnalysisReport {
  dataset_name: string;
  question: string;
  title: string;
  executive_summary: string;
  insights: ReportInsight[];
  charts: ReportChart[];
  tables: ReportTable[];
  methodology?: string;
  recommendations?: string[];
  generated_at?: string;
}

export type ActivityType =
  | 'info'
  | 'thinking'
  | 'text'
  | 'tool_call'
  | 'tool_result'
  | 'error';

export interface ActivityLog {
  id: string;
  timestamp: string;
  type: ActivityType;
  content?: string;
  name?: string;
  args?: Record<string, unknown>;
  result?: string;
}

export interface UploadedFile {
  name: string;
  content?: string;
  gsUri?: string;
  localPath?: string;
  isLocal?: boolean;
  isGcsUri?: boolean;
  size?: number;
  driveId?: string;
  mimeType?: string;
}

declare global {
  interface Window {
    gapi: any;
    google?: any;
  }
  const google: any;
}
