import { Router } from "express";

import { authenticate } from "../../middleware/auth.middleware.js";
import { jobsController } from "./jobs.controller.js";

const router = Router();

router.post("/:jobId/cancel", authenticate, jobsController.cancel);

export default router;