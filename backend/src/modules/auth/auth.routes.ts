
import { Router } from "express";

import { authController } from "./auth.controller.js";
import { authenticate } from "../../middleware/auth.middleware.js";
import { validateOrigin } from "../../middleware/origin.middleware.js";

import {
    loginRateLimiter,
    registerRateLimiter,
    refreshRateLimiter,
} from "../../middleware/rate-limit.middleware.js";

const router = Router();

router.post("/register", validateOrigin, registerRateLimiter, authController.register);
router.post("/login", validateOrigin, loginRateLimiter, authController.login);
router.post("/refresh", validateOrigin, refreshRateLimiter, authController.refresh);
router.post("/logout", validateOrigin, authController.logout);
router.post("/logout-all", validateOrigin, authenticate, authController.logoutAll);

export default router;
