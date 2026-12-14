import prismaPkg from "@prisma/client";
import type { NextFunction, Request, Response } from "express";

const { Prisma } = prismaPkg;

export function asyncHandler(
  handler: (req: Request, res: Response, next: NextFunction) => Promise<void>
) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

export function sendBadRequest(res: Response, message: string) {
  res.status(400).json({ error: message });
}

export function sendNotFound(res: Response, message: string) {
  res.status(404).json({ error: message });
}

function getPrismaKnownErrorCode(err: unknown): string | null {
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    return err.code;
  }
  if (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    typeof (err as { code?: unknown }).code === "string" &&
    "name" in err &&
    (err as { name?: unknown }).name === "PrismaClientKnownRequestError"
  ) {
    return (err as { code: string }).code;
  }
  return null;
}

export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  next: NextFunction
) {
  if (res.headersSent) {
    next(err);
    return;
  }

  const prismaCode = getPrismaKnownErrorCode(err);
  if (prismaCode === "P2002") {
    res.status(409).json({ error: "Already exists" });
    return;
  }
  if (prismaCode === "P2025") {
    res.status(404).json({ error: "Not found" });
    return;
  }

  console.error(err);
  res.status(500).json({ error: "Internal server error" });
}
