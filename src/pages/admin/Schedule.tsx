import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format, startOfDay } from "date-fns";
import { es } from "date-fns/locale";
import { toast } from "sonner";
import { AlertTriangle, ArrowLeft, Minus, Plus } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent } from "@/components/ui/card";
import { Button, buttonVariants } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import {
  DayHours,
  INTERVAL_OPTIONS,
  WEEKDAY_NAMES,
  WEEKDAY_ORDER,
  WEEKDAY_PLURAL,
  fromMinutes,
  generateSlots,
  getDaySchedule,
  getSlotsForDate,
  intervalLabel,
  sameHours,
  toDateKey,
  toHHmm,
  toMinutes,
  useBusinessHours,
  useScheduleExceptions,
  weeklyHours,
} from "@/lib/schedule";

const STEP = 30; // minutos que suma/resta cada botón − / +
const MAX_CLOSE = 23 * 60 + 59;

const TimeStepper = ({
  label,
  value,
  onMinus,
  onPlus,
  minusDisabled,
  plusDisabled,
  minusLabel,
  plusLabel,
}: {
  label: string;
  value: string;
  onMinus: () => void;
  onPlus: () => void;
  minusDisabled: boolean;
  plusDisabled: boolean;
  minusLabel: string;
  plusLabel: string;
}) => (
  <div className="rounded-xl border border-border bg-background p-4">
    <p className="mb-2 text-sm font-medium text-muted-foreground">{label}</p>
    <div className="flex items-center justify-between gap-2">
      <Button variant="outline" size="icon" className="h-11 w-11" onClick={onMinus} disabled={minusDisabled} aria-label={minusLabel}>
        <Minus className="h-5 w-5" />
      </Button>
      <span className="text-3xl font-extrabold tabular-nums">{value}</span>
      <Button variant="outline" size="icon" className="h-11 w-11" onClick={onPlus} disabled={plusDisabled} aria-label={plusLabel}>
        <Plus className="h-5 w-5" />
      </Button>
    </div>
  </div>
);

const Schedule = () => {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [user, setUser] = useState<unknown>(null);

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (!session) navigate("/auth");
      else setUser(session.user);
    });
  }, [navigate]);

  const { data: businessHours, isLoading: loadingHours, error: hoursError } = useBusinessHours();
  const { data: exceptions, isLoading: loadingExceptions } = useScheduleExceptions();

  const today = startOfDay(new Date());
  const [selectedDate, setSelectedDate] = useState<Date>(today);
  const dateKey = toDateKey(selectedDate);
  const weekday = selectedDate.getDay();
  const isToday = dateKey === toDateKey(today);

  const saved = getDaySchedule(selectedDate, businessHours, exceptions);
  const habitual = weeklyHours(weekday, businessHours);
  const hasException = saved.source === "exception";

  // Borrador de lo que el admin está editando para el día elegido.
  const [draft, setDraft] = useState<DayHours>(saved);
  const [note, setNote] = useState("");
  const [applyAll, setApplyAll] = useState(false);

  // Se reinicia al cambiar de día o cuando cambia lo guardado para ese día.
  const savedKey = `${dateKey}|${JSON.stringify(saved)}`;
  useEffect(() => {
    const { isOpen, openTime, closeTime, interval } = saved;
    setDraft({ isOpen, openTime, closeTime, interval });
    setNote(saved.note ?? "");
    setApplyAll(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedKey]);

  const { data: dayReservations } = useQuery({
    queryKey: ["schedule-day-reservations", dateKey],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("reservations")
        .select("reservation_time, client_name, status")
        .eq("reservation_date", dateKey)
        .neq("status", "cancelled");
      if (error) throw error;
      return data;
    },
  });

  // ---------- Turnos resultantes ----------
  const slots = draft.isOpen ? generateSlots(draft.openTime, draft.closeTime, draft.interval) : [];
  const visibleNow = new Set(getSlotsForDate(draft, selectedDate));
  const bookedSlots = new Set((dayReservations ?? []).map((r) => toHHmm(r.reservation_time)));
  const hasPast = slots.some((s) => !visibleNow.has(s));
  const reservationsOutside = (dayReservations ?? []).filter((r) => !slots.includes(toHHmm(r.reservation_time)));

  // ---------- Controles ----------
  const open = toMinutes(draft.openTime);
  const close = toMinutes(draft.closeTime);
  const setOpen = (m: number) => setDraft({ ...draft, openTime: fromMinutes(m) });
  const setClose = (m: number) => setDraft({ ...draft, closeTime: fromMinutes(m) });
  const setInterval = (interval: number) =>
    setDraft({
      ...draft,
      interval,
      closeTime: fromMinutes(Math.min(MAX_CLOSE, Math.max(close, open + interval))),
    });
  const intervalOptions = INTERVAL_OPTIONS.includes(draft.interval)
    ? INTERVAL_OPTIONS
    : [...INTERVAL_OPTIONS, draft.interval].sort((a, b) => a - b);

  // ---------- Guardar ----------
  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["business-hours"] });
    queryClient.invalidateQueries({ queryKey: ["schedule-exceptions"] });
  };
  const deleteException = async () => {
    const { error } = await supabase.from("schedule_exceptions").delete().eq("exception_date", dateKey);
    if (error) throw error;
  };
  const describe = (h: DayHours) => (h.isOpen ? `abre de ${h.openTime} a ${h.closeTime}` : "queda cerrado");

  const save = useMutation({
    mutationFn: async () => {
      if (draft.isOpen && slots.length === 0) {
        throw new Error("Con ese horario no entra ningún turno. Ajustá la apertura, el cierre o la duración.");
      }
      if (applyAll) {
        const { error } = await supabase.from("business_hours").upsert({
          weekday,
          is_open: draft.isOpen,
          open_time: draft.openTime,
          close_time: draft.closeTime,
          slot_interval_minutes: draft.interval,
        });
        if (error) throw error;
        if (hasException) await deleteException();
        return `Listo: todos los ${WEEKDAY_PLURAL[weekday]} ${describe(draft)}.`;
      }

      const dayName = `el ${format(selectedDate, "EEEE d 'de' MMMM", { locale: es })}`;
      if (sameHours(draft, habitual) && !note.trim()) {
        if (hasException) await deleteException();
        return `Listo: ${dayName} usa el horario habitual.`;
      }
      const { error } = await supabase.from("schedule_exceptions").upsert({
        exception_date: dateKey,
        is_open: draft.isOpen,
        open_time: draft.isOpen ? draft.openTime : null,
        close_time: draft.isOpen ? draft.closeTime : null,
        slot_interval_minutes: draft.isOpen ? draft.interval : null,
        note: note.trim() || null,
      });
      if (error) throw error;
      return `Listo: ${dayName} ${describe(draft)}.`;
    },
    onSuccess: (message) => {
      toast.success(message);
      invalidate();
    },
    onError: (e: Error) => toast.error("No se pudo guardar", { description: e.message }),
  });

  const reset = useMutation({
    mutationFn: deleteException,
    onSuccess: () => {
      toast.success("Ese día vuelve al horario habitual");
      invalidate();
    },
    onError: (e: Error) => toast.error("No se pudo cambiar", { description: e.message }),
  });

  if (!user) return null;

  // ---------- Marcas del calendario ----------
  const exceptionKeys = new Set((exceptions ?? []).filter((e) => e.is_open).map((e) => e.exception_date));
  const isClosed = (d: Date) => !getDaySchedule(d, businessHours, exceptions).isOpen;
  const isSpecial = (d: Date) => exceptionKeys.has(toDateKey(d));

  const loading = loadingHours || loadingExceptions;

  return (
    <div className="min-h-screen bg-background">
      <nav className="border-b border-border bg-card/50 backdrop-blur-sm">
        <div className="container mx-auto px-4 py-4">
          <Button variant="ghost" onClick={() => navigate("/admin")} size="sm" className="text-xs md:text-sm">
            <ArrowLeft className="mr-2 h-4 w-4" />
            <span className="hidden sm:inline">Volver al Dashboard</span>
            <span className="sm:hidden">Volver</span>
          </Button>
        </div>
      </nav>

      <main className="container mx-auto max-w-6xl px-4 py-6 md:py-8">
        <h1 className="mb-2 text-2xl font-bold text-foreground md:text-3xl">Horarios de Reserva</h1>
        <p className="mb-6 text-sm text-muted-foreground md:text-base">
          Tocá un día del calendario para ver y cambiar su horario.
        </p>

        {hoursError && (
          <Card className="mb-6 border-destructive">
            <CardContent className="pt-6 text-sm text-destructive">
              No se pudieron cargar los horarios. Verificá que las migraciones de horarios estén aplicadas en Supabase.
            </CardContent>
          </Card>
        )}

        {loading ? (
          <div className="flex justify-center py-8">
            <div className="h-8 w-8 animate-spin rounded-full border-b-2 border-primary"></div>
          </div>
        ) : (
          <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
            {/* ---------- Calendario ---------- */}
            <Card className="border-border bg-card">
              <CardContent className="p-4 md:p-6">
                <Calendar
                  mode="single"
                  locale={es}
                  required
                  selected={selectedDate}
                  onSelect={(d) => d && setSelectedDate(startOfDay(d))}
                  disabled={(d) => startOfDay(d) < today}
                  modifiers={{ closed: isClosed, special: isSpecial }}
                  modifiersClassNames={{
                    closed: "line-through text-muted-foreground border border-dashed border-muted-foreground/40",
                    special:
                      "relative after:absolute after:bottom-1.5 after:left-1/2 after:h-0.5 after:w-3.5 after:-translate-x-1/2 after:rounded-full after:bg-primary after:content-[''] aria-selected:after:bg-primary-foreground",
                  }}
                  className="p-0"
                  classNames={{
                    months: "w-full",
                    month: "w-full space-y-4",
                    caption: "relative flex items-center justify-center pt-1",
                    caption_label: "text-base font-semibold capitalize",
                    nav_button: cn(buttonVariants({ variant: "outline" }), "h-10 w-10 bg-transparent p-0"),
                    table: "w-full border-collapse",
                    head_row: "grid grid-cols-7 gap-1",
                    head_cell: "text-center text-xs font-medium capitalize text-muted-foreground",
                    row: "mt-1 grid grid-cols-7 gap-1",
                    cell: "p-0 text-center",
                    day: cn(buttonVariants({ variant: "ghost" }), "h-12 w-full p-0 text-base font-medium aria-selected:opacity-100"),
                    day_today: "border border-primary",
                    day_disabled: "text-muted-foreground opacity-40",
                  }}
                />

                <div className="mt-4 flex flex-wrap gap-4 text-xs text-muted-foreground">
                  <span className="inline-flex items-center gap-2">
                    <span className="h-3.5 w-3.5 rounded border border-border" />
                    Horario habitual
                  </span>
                  <span className="inline-flex items-center gap-2">
                    <span className="relative h-3.5 w-3.5 rounded border border-border">
                      <span className="absolute bottom-0.5 left-0.5 h-0.5 w-2 rounded-full bg-primary" />
                    </span>
                    Horario especial
                  </span>
                  <span className="inline-flex items-center gap-2">
                    <span className="h-3.5 w-3.5 rounded border border-dashed border-muted-foreground/60" />
                    Cerrado
                  </span>
                </div>

                <div className="mt-5 border-t border-border pt-4">
                  <h2 className="mb-2 text-sm font-semibold text-foreground">Horario habitual de la semana</h2>
                  <dl className="grid grid-cols-1 gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
                    {WEEKDAY_ORDER.map((wd) => {
                      const h = weeklyHours(wd, businessHours);
                      return (
                        <div key={wd} className="flex justify-between gap-2 py-0.5">
                          <dt className="text-muted-foreground">{WEEKDAY_NAMES[wd]}</dt>
                          <dd className={h.isOpen ? "font-medium" : "text-muted-foreground"}>
                            {h.isOpen ? `${h.openTime} a ${h.closeTime}` : "Cerrado"}
                          </dd>
                        </div>
                      );
                    })}
                  </dl>
                </div>
              </CardContent>
            </Card>

            {/* ---------- Día elegido ---------- */}
            <Card className="border-border bg-card">
              <CardContent className="flex flex-col gap-6 p-4 md:p-6">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="mb-1 text-xs font-semibold uppercase tracking-wider text-primary">
                      {isToday ? "Hoy" : "Día elegido"}
                    </p>
                    <h2 className="text-2xl font-extrabold text-foreground first-letter:uppercase">
                      {format(selectedDate, "EEEE d 'de' MMMM", { locale: es })}
                    </h2>
                    <p className="mt-1 text-sm text-muted-foreground">
                      {hasException
                        ? "Este día tiene un horario especial."
                        : `Usa el horario habitual de los ${WEEKDAY_PLURAL[weekday]}.`}
                    </p>
                  </div>
                  <div className="flex h-11 items-center gap-3 rounded-full border border-border px-4">
                    <Switch
                      id="day-open"
                      checked={draft.isOpen}
                      onCheckedChange={(isOpen) => setDraft({ ...draft, isOpen })}
                    />
                    <Label htmlFor="day-open" className="cursor-pointer text-sm font-semibold">
                      {draft.isOpen ? "Abierto" : "Cerrado"}
                    </Label>
                  </div>
                </div>

                {draft.isOpen ? (
                  <>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <TimeStepper
                        label="Abre a las"
                        value={draft.openTime}
                        onMinus={() => setOpen(Math.max(0, open - STEP))}
                        onPlus={() => setOpen(Math.min(close - draft.interval, open + STEP))}
                        minusDisabled={open - STEP < 0}
                        plusDisabled={open + STEP > close - draft.interval}
                        minusLabel="Abrir 30 minutos antes"
                        plusLabel="Abrir 30 minutos después"
                      />
                      <TimeStepper
                        label="Cierra a las"
                        value={draft.closeTime}
                        onMinus={() => setClose(Math.max(open + draft.interval, close - STEP))}
                        onPlus={() => setClose(Math.min(MAX_CLOSE, close + STEP))}
                        minusDisabled={close - STEP < open + draft.interval}
                        plusDisabled={close >= MAX_CLOSE}
                        minusLabel="Cerrar 30 minutos antes"
                        plusLabel="Cerrar 30 minutos después"
                      />
                    </div>

                    <div>
                      <p className="mb-2 text-sm font-medium text-muted-foreground">Cada turno dura</p>
                      <div className="flex flex-wrap gap-2">
                        {intervalOptions.map((m) => (
                          <Button
                            key={m}
                            variant={draft.interval === m ? "default" : "outline"}
                            className="h-11 rounded-full px-5"
                            aria-pressed={draft.interval === m}
                            onClick={() => setInterval(m)}
                          >
                            {intervalLabel(m)}
                          </Button>
                        ))}
                      </div>
                    </div>

                    <div>
                      <p className="mb-2 text-sm text-muted-foreground">
                        {slots.length > 0
                          ? `Así lo van a ver tus clientes: ${slots.length} turnos, el último a las ${slots[slots.length - 1]}.`
                          : "Con este horario no entra ningún turno."}
                      </p>
                      <div className="flex flex-wrap gap-2">
                        {slots.map((s) => {
                          const past = !visibleNow.has(s);
                          const booked = bookedSlots.has(s);
                          return (
                            <span
                              key={s}
                              title={past ? "Ya pasó" : booked ? "Reservado" : "Disponible"}
                              className={cn(
                                "inline-flex h-9 items-center rounded-md border px-3 text-sm font-semibold tabular-nums",
                                past
                                  ? "border-border text-muted-foreground/50 line-through"
                                  : booked
                                    ? "border-primary/50 bg-primary/10 text-primary"
                                    : "border-border bg-background",
                              )}
                            >
                              {s}
                              {booked && !past && <span className="ml-1 text-xs font-normal">· reservado</span>}
                            </span>
                          );
                        })}
                      </div>
                      {hasPast && (
                        <p className="mt-2 text-xs text-muted-foreground">
                          Los turnos tachados ya pasaron: los clientes no los ven.
                        </p>
                      )}
                    </div>
                  </>
                ) : (
                  <div className="rounded-xl border border-dashed border-border bg-background px-5 py-7 text-center">
                    <p className="mb-1 text-lg font-bold">Cerrado</p>
                    <p className="text-sm text-muted-foreground">Ese día los clientes no van a poder reservar.</p>
                  </div>
                )}

                {reservationsOutside.length > 0 && (
                  <div className="flex gap-2 rounded-md border border-yellow-600/50 bg-yellow-600/10 p-3 text-sm">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-yellow-500" />
                    <div>
                      Hay {reservationsOutside.length} reserva(s) que quedan fuera de este horario:{" "}
                      {reservationsOutside.map((r) => `${toHHmm(r.reservation_time)} (${r.client_name})`).join(", ")}.
                      No se cancelan solas: avisá al cliente y gestionalas en Reservas.
                    </div>
                  </div>
                )}

                <div className="flex flex-col gap-4 border-t border-border pt-5">
                  <div className="flex min-h-11 items-center gap-3">
                    <Checkbox
                      id="apply-all"
                      checked={applyAll}
                      onCheckedChange={(v) => setApplyAll(v === true)}
                      className="h-5 w-5"
                    />
                    <Label htmlFor="apply-all" className="cursor-pointer text-sm md:text-base">
                      Usar este horario para todos los {WEEKDAY_PLURAL[weekday]}
                    </Label>
                  </div>

                  {!applyAll && (
                    <div className="space-y-1">
                      <Label htmlFor="day-note" className="text-xs text-muted-foreground">
                        Nota para los clientes (opcional)
                      </Label>
                      <Input
                        id="day-note"
                        value={note}
                        onChange={(e) => setNote(e.target.value)}
                        placeholder="Ej: Feriado, cerramos temprano"
                        maxLength={120}
                        className="bg-background"
                      />
                    </div>
                  )}

                  <div className="flex flex-wrap gap-2">
                    <Button
                      className="h-12 px-6 text-base font-bold"
                      onClick={() => save.mutate()}
                      disabled={save.isPending || !!hoursError}
                    >
                      {save.isPending ? "Guardando..." : "Guardar"}
                    </Button>
                    {hasException && (
                      <Button
                        variant="outline"
                        className="h-12"
                        onClick={() => reset.mutate()}
                        disabled={reset.isPending}
                      >
                        Volver al horario habitual
                      </Button>
                    )}
                  </div>
                </div>
              </CardContent>
            </Card>
          </div>
        )}
      </main>
    </div>
  );
};

export default Schedule;
