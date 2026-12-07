import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { supabase } from "@/integrations/supabase/client";
import type { Tables } from "@/integrations/supabase/types";

export type BusinessHours = Tables<"business_hours">;
export type ScheduleException = Tables<"schedule_exceptions">;

export interface DayHours {
  isOpen: boolean;
  openTime: string; // "HH:mm"
  closeTime: string; // "HH:mm"
  interval: number; // duración de cada turno, en minutos
}

export interface DaySchedule extends DayHours {
  source: "weekly" | "exception";
  note?: string | null;
}

/** 0 = domingo ... 6 = sábado (igual que Date.getDay). */
export const WEEKDAY_NAMES = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];
export const WEEKDAY_PLURAL = ["domingos", "lunes", "martes", "miércoles", "jueves", "viernes", "sábados"];
/** Orden de presentación: lunes primero. */
export const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0];
export const INTERVAL_OPTIONS = [15, 30, 45, 60, 90];

/** Horario usado si todavía no hay configuración en la base. */
export const DEFAULT_HOURS: DayHours = {
  isOpen: true,
  openTime: "08:00",
  closeTime: "21:00",
  interval: 60,
};

/** "08:00:00" → "08:00" */
export const toHHmm = (time: string | null | undefined) => (time ?? "").substring(0, 5);

export const toMinutes = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
};

export const fromMinutes = (minutes: number) =>
  `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

export const toDateKey = (date: Date) => format(date, "yyyy-MM-dd");

export const intervalLabel = (m: number) =>
  m < 60 ? `${m} min` : m % 60 === 0 ? `${m / 60} hora${m > 60 ? "s" : ""}` : `${Math.floor(m / 60)} h ${m % 60} min`;

/** Turnos que empiezan desde la apertura y terminan antes (o justo) del cierre. */
export function generateSlots(openTime: string, closeTime: string, interval: number): string[] {
  if (!openTime || !closeTime || !interval || interval <= 0) return [];
  const slots: string[] = [];
  const close = toMinutes(closeTime);
  for (let t = toMinutes(openTime); t + interval <= close; t += interval) {
    slots.push(fromMinutes(t));
  }
  return slots;
}

export const sameHours = (a: DayHours, b: DayHours) =>
  a.isOpen === b.isOpen &&
  (!a.isOpen || (a.openTime === b.openTime && a.closeTime === b.closeTime && a.interval === b.interval));

export function weeklyHours(weekday: number, weekly: BusinessHours[] | undefined): DayHours {
  const day = weekly?.find((d) => d.weekday === weekday);
  if (!day) return { ...DEFAULT_HOURS };
  return {
    isOpen: day.is_open,
    openTime: toHHmm(day.open_time),
    closeTime: toHHmm(day.close_time),
    interval: day.slot_interval_minutes,
  };
}

/** Horario efectivo de una fecha: el día especial (si existe) reemplaza al horario semanal. */
export function getDaySchedule(
  date: Date,
  weekly: BusinessHours[] | undefined,
  exceptions: ScheduleException[] | undefined,
): DaySchedule {
  const base = weeklyHours(date.getDay(), weekly);
  const exception = exceptions?.find((e) => e.exception_date === toDateKey(date));
  if (!exception) return { ...base, source: "weekly" };
  return {
    isOpen: exception.is_open,
    // Un día especial cerrado no guarda horas: se usan las del horario semanal como referencia.
    openTime: toHHmm(exception.open_time) || base.openTime,
    closeTime: toHHmm(exception.close_time) || base.closeTime,
    interval: exception.slot_interval_minutes ?? base.interval,
    source: "exception",
    note: exception.note,
  };
}

/** Turnos de una fecha. Si la fecha es hoy, omite los horarios que ya pasaron. */
export function getSlotsForDate(hours: DayHours, date: Date, now: Date = new Date()): string[] {
  if (!hours.isOpen) return [];
  const slots = generateSlots(hours.openTime, hours.closeTime, hours.interval);
  if (toDateKey(date) !== toDateKey(now)) return slots;
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  return slots.filter((slot) => toMinutes(slot) > nowMinutes);
}

export const useBusinessHours = () =>
  useQuery({
    queryKey: ["business-hours"],
    queryFn: async () => {
      const { data, error } = await supabase.from("business_hours").select("*").order("weekday");
      if (error) throw error;
      return data;
    },
  });

/** Días especiales desde hoy en adelante. */
export const useScheduleExceptions = () =>
  useQuery({
    queryKey: ["schedule-exceptions"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("schedule_exceptions")
        .select("*")
        .gte("exception_date", toDateKey(new Date()))
        .order("exception_date");
      if (error) throw error;
      return data;
    },
  });
