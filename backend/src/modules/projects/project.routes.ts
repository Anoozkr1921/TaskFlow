
import { Router } from "express";

import { authenticate } from "../../middleware/auth.middleware.js";
import { projectController } from "./project.controller.js";

const router = Router();

router.post("/", authenticate, projectController.create);
router.get("/", authenticate, projectController.list);

router.get("/:projectId", authenticate, projectController.getById);
router.patch("/:projectId", authenticate, projectController.update);
router.delete("/:projectId", authenticate, projectController.delete);

export default router;
