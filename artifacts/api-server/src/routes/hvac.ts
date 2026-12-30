import { Router, type IRouter } from "express";
import { ConnectorsClient } from "@replit/connectors-sdk";
import {
  GetHvacConfigResponse,
  SendHvacLeadBody,
  SendHvacLeadResponse,
} from "@workspace/api-zod";

const router: IRouter = Router();
const connectors = new ConnectorsClient();

function getConfiguredValue(key: string): string | null {
  const value = process.env[key]?.trim();
  return value || null;
}

function isEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function encodeHeader(value: string): string {
  return `=?UTF-8?B?${Buffer.from(value, "utf8").toString("base64")}?=`;
}

const objectLabels: Record<string, string> = {
  apartment: "квартира",
  cottage: "коттедж / частный дом",
  commercial: "коммерческий объект",
};

const systemLabels: Record<string, string> = {
  split: "сплит-система",
  air_inlet: "бризер",
  ventilation: "приточно-вытяжная вентиляция",
  boiler: "котельная / отопление",
};

router.get("/hvac-config", (_req, res) => {
  const maxUrl = getConfiguredValue("HVAC_PUBLIC_MAX_URL");
  const email = getConfiguredValue("HVAC_PUBLIC_EMAIL");
  const data = GetHvacConfigResponse.parse({
    phone: getConfiguredValue("HVAC_PUBLIC_PHONE"),
    email: email && isEmail(email) ? email : null,
    maxUrl: maxUrl && /^https:\/\/max\.ru\/.+/i.test(maxUrl) ? maxUrl : null,
    address: getConfiguredValue("HVAC_PUBLIC_ADDRESS"),
    officeHours: getConfiguredValue("HVAC_PUBLIC_OFFICE_HOURS"),
  });

  res.json(data);
});

router.post("/hvac/send-lead", async (req, res): Promise<void> => {
  const parsed = SendHvacLeadBody.safeParse(req.body);
  if (!parsed.success || parsed.data.consent !== true) {
    res.status(400).json({ error: "Проверьте поля формы и подтвердите согласие." });
    return;
  }

  const input = parsed.data;
  if (input.website.trim()) {
    res.status(400).json({ error: "Проверьте форму и попробуйте ещё раз." });
    return;
  }

  const recipient = getConfiguredValue("HVAC_LEAD_EMAIL_TO");
  if (!recipient || !isEmail(recipient)) {
    req.log.warn("HVAC lead delivery is not configured");
    res.status(503).json({
      error: "Демо-заявка не отправлена: почта для приёма обращений не настроена.",
    });
    return;
  }

  try {
    const connections = await connectors.listConnections({
      connector_names: "google-mail",
      refresh_policy: "none",
    });
    if (connections.length !== 1) {
      req.log.error("HVAC lead delivery requires exactly one active Gmail connection");
      res.status(503).json({
        error: "Отправка обращений временно недоступна. Попробуйте позже.",
      });
      return;
    }

    const details = [
      `Тип обращения: ${input.kind === "estimate" ? "расчёт мощности и сметы" : "выезд инженера на замер"}`,
      input.name?.trim() ? `Имя: ${input.name.trim()}` : null,
      `Контакт для связи: ${input.contact.trim()}`,
      input.message?.trim() ? `Комментарий: ${input.message.trim()}` : null,
      `Объект: ${objectLabels[input.objectType]}`,
      `Система: ${systemLabels[input.systemType]}`,
      `Площадь: ${input.areaM2} м²`,
      `Солнечная сторона: ${input.sunnySide ? "да" : "нет"}`,
      `Расчётная зимняя температура: ${input.designWinterC} °C`,
      `Ориентир мощности: ${input.capacityKw} кВт`,
      `Демо-оценка монтажа: ${input.estimatedPriceRub.toLocaleString("ru-RU")} ₽`,
      "Согласие на обработку персональных данных: получено.",
    ].filter((line): line is string => line !== null);

    const rawMessage = [
      `To: ${recipient}`,
      `Subject: ${encodeHeader("Новая заявка — СибКлимат 55")}`,
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=UTF-8",
      "Content-Transfer-Encoding: 8bit",
      "",
      details.join("\n\n"),
    ].join("\r\n");

    const delivery = await connectors.proxy(
      "google-mail",
      "/gmail/v1/users/me/messages/send",
      {
        connectionId: connections[0].id,
        method: "POST",
        body: { raw: Buffer.from(rawMessage, "utf8").toString("base64url") },
      },
    );

    if (!delivery.ok) {
      req.log.error(
        { statusCode: delivery.status },
        "Gmail rejected HVAC lead delivery",
      );
      res.status(503).json({
        error: "Не удалось отправить обращение. Попробуйте позже.",
      });
      return;
    }

    req.log.info("HVAC lead email delivered");
    res.json(
      SendHvacLeadResponse.parse({
        message: "Заявка отправлена. Мы свяжемся с вами.",
      }),
    );
  } catch {
    req.log.error("HVAC lead email delivery failed");
    res.status(503).json({
      error: "Не удалось отправить обращение. Попробуйте позже.",
    });
  }
});

export default router;
