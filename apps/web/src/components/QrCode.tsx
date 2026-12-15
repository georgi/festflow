import { useMemo } from "react";
import QRCode from "qrcode";
import { cn } from "@/lib/utils";

export type QrCodeProps = {
  value: string;
  size?: number;
  quietZone?: number;
  errorCorrectionLevel?: "L" | "M" | "Q" | "H";
  fgColor?: string;
  bgColor?: string;
  label?: string;
  testId?: string;
  className?: string;
};

type QrMatrixSvg = {
  total: number;
  pathData: string;
};

function buildQrSvgData(
  value: string,
  errorCorrectionLevel: "L" | "M" | "Q" | "H",
  quietZone: number
): QrMatrixSvg | null {
  const trimmed = value.trim();
  if (!trimmed) return null;

  try {
    const qr = QRCode.create(trimmed, { errorCorrectionLevel });
    const moduleCount = qr.modules.size;
    const segments: string[] = [];

    for (let row = 0; row < moduleCount; row++) {
      let col = 0;
      while (col < moduleCount) {
        if (qr.modules.get(row, col)) {
          const runStart = col;
          while (col < moduleCount && qr.modules.get(row, col)) {
            col++;
          }
          const runLength = col - runStart;
          segments.push(
            `M${runStart + quietZone} ${row + quietZone}h${runLength}v1h-${runLength}z`
          );
        } else {
          col++;
        }
      }
    }

    return {
      total: moduleCount + quietZone * 2,
      pathData: segments.join("")
    };
  } catch {
    return null;
  }
}

export function QrCode({
  value,
  size = 200,
  quietZone = 4,
  errorCorrectionLevel = "M",
  fgColor = "#0f172a",
  bgColor = "#ffffff",
  label,
  testId = "qr-code-svg",
  className
}: QrCodeProps) {
  const matrix = useMemo(
    () => buildQrSvgData(value, errorCorrectionLevel, quietZone),
    [value, errorCorrectionLevel, quietZone]
  );

  if (!matrix) {
    return null;
  }

  return (
    <svg
      data-testid={testId}
      role="img"
      aria-label={label ?? value}
      width={size}
      height={size}
      viewBox={`0 0 ${matrix.total} ${matrix.total}`}
      shapeRendering="crispEdges"
      className={cn("block bg-white max-w-full h-auto", className)}
    >
      <rect x={0} y={0} width={matrix.total} height={matrix.total} fill={bgColor} />
      <path d={matrix.pathData} fill={fgColor} />
    </svg>
  );
}
