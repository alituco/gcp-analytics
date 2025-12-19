import type { Request, Response } from "express";

export function hello(_req: Request, res: Response) {
  res.status(200).send("hello from dunn backend!");
}
