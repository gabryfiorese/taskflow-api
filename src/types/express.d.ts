declare global {
  namespace Express {
    interface Request {
      user?: {
        userId: string;
        email: string;
        name?: string | null;
      };
      file?: Express.Multer.File;
    }
  }
}

export {};
