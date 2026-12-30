import { Router, type IRouter } from "express";
import healthRouter from "./health";
import hvacRouter from "./hvac";

const router: IRouter = Router();
router.use(healthRouter);
router.use(hvacRouter);
export default router;
