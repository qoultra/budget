// Чистая математика бюджета — без React, чтобы её можно было гонять в тестах.

// ---------- helpers ----------
export const pad = (n) => String(n).padStart(2, "0");
export const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
export const dateFromISO = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
export const daysBetween = (a, b) => Math.round((dateFromISO(b) - dateFromISO(a)) / 86400000);
export const addDays = (iso, n) => { const d = dateFromISO(iso); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
export const parseNum = (v) => { const n = parseFloat(String(v).replace(/\s/g, "").replace(",", ".")); return isFinite(n) ? n : NaN; };
export const sumObl = (obl) => (obl || []).reduce((s, o) => s + (parseNum(o.amount) || 0), 0);
export const goalBalance = (goal, contribs) =>
  Number(goal.seed || 0) + contribs.filter((c) => c.goalId === goal.id).reduce((s, c) => s + c.amount, 0);

// дата движения копилки (по created_at)
export const contribDate = (c) => (c.createdAt || "").slice(0, 10);
// принадлежит ли движение копилки периоду: по явной привязке, а для старых строк — по дате.
// period.nextStartISO (есть у закрытых периодов в архиве) ограничивает диапазон сверху.
export const contribInPeriod = (c, period) => {
  if (c.periodId) return c.periodId === period.id;
  const d = contribDate(c);
  // «остаток периода» пишется в момент закрытия, то есть датой старта следующего — относится к закрытому
  if (c.source === "month_close") return !!period.nextStartISO && d === period.nextStartISO;
  return d >= period.startISO && (!period.nextStartISO || d < period.nextStartISO);
};
// с какого дня размазывать разовый: плановый (бензин, страховка, bollo) — с даты, когда его внесли,
// чтобы кольцо резервировало деньги заранее; обычный — с даты оплаты
export const extraFlowDate = (e) => (e.planned && e.addedOn && e.addedOn < (e.date || "")) ? e.addedOn : e.date;

// строка таблицы periods → объект периода в приложении
export const rowToPeriod = (per) => ({ id: per.id, label: per.label, livingBudget: Number(per.living_budget),
  totalDays: per.total_days, startISO: per.start_date,
  income: Number(per.income || 0), obligations: per.obligations || [],
  extras: per.extras || [],
  reservedSavings: Number(per.reserved_savings || 0), debt: Number(per.debt || 0) });

// ---------- math (envelope + доходы, отправленные в бюджет) ----------
export function computeMath({ period, entries, incomes, contribs, today = todayStr() }) {
  const idxRaw = daysBetween(period.startISO, today);
  const todayIndex = Math.max(0, Math.min(idxRaw, period.totalDays - 1));
  const daysRemaining = Math.max(1, period.totalDays - todayIndex);
  const completedDays = todayIndex;

  // база считается от копилки НА СТАРТЕ периода: прошлые дни не переписываются.
  // все движения внутри периода (разовые, доходы «в бюджет», пополнения/снятия копилки)
  // размазываются от СВОЕЙ даты до конца периода.
  const inPeriod = contribs.filter((c) => contribInPeriod(c, period));
  const periodStartSavings = inPeriod.filter((c) => c.source === "period_start").reduce((s, c) => s + c.amount, 0);
  const manualMoves = inPeriod.filter((c) => c.source === "manual");
  const manualSum = manualMoves.reduce((s, c) => s + c.amount, 0);
  // «сэкономлено»: перевод излишка прошедших дней в копилку.
  // уменьшает котёл, но НЕ размазывается по будущим дням — база не меняется.
  const savedSum = inPeriod.filter((c) => c.source === "saved").reduce((s, c) => s + c.amount, 0);
  // разовые расходы, оплаченные «из копилки» (отрицательные взносы source='oneoff').
  // они уменьшают накопления и НЕ должны возвращаться в дневной лимит.
  const oneoffSavings = inPeriod.filter((c) => c.source === "oneoff").reduce((s, c) => s + c.amount, 0);
  // взнос периода в копилку — по строке period_start; у самого первого периода (до появления
  // contributions) такой строки нет, там берём сохранённое reserved_savings
  const startSavings = periodStartSavings > 0 ? periodStartSavings : (period.reservedSavings || 0);
  const reservedSavings = period.income > 0 ? startSavings : period.reservedSavings;
  const oneoffSum = sumObl(period.extras);
  // долг прошлого периода (перерасход) вычитается из «на жизнь»: доход вводится полный
  const coreLiving = period.income > 0
    ? Math.max(0, period.income - sumObl(period.obligations) - startSavings - (period.debt || 0))
    : period.livingBudget;

  const budgetIncome = incomes.filter((i) => i.status === "budget" && i.periodId === period.id)
    .reduce((s, i) => s + i.amount, 0);
  const livingPool = coreLiving + budgetIncome - oneoffSum - manualSum - savedSum; // итоговый котёл на жизнь
  const baselineDaily = coreLiving / period.totalDays;                   // чистая база

  // датированные потоки: разовые «из жизни» (−), доходы «в бюджет» (+),
  // пополнение копилки (−) и снятие из копилки (+) — каждый от своей даты
  const idxOf = (iso) => Math.max(0, Math.min(daysBetween(period.startISO, iso || today), period.totalDays - 1));
  const flows = [
    ...(period.extras || []).map((e) => { const i0 = idxOf(extraFlowDate(e)); return { i0, share: -((parseNum(e.amount) || 0) / (period.totalDays - i0)) }; }),
    ...incomes.filter((i) => i.status === "budget" && i.periodId === period.id)
      .map((i) => { const i0 = idxOf(i.date); return { i0, share: (i.amount || 0) / (period.totalDays - i0) }; }),
    ...manualMoves.map((c) => { const i0 = idxOf(contribDate(c)); return { i0, share: -(c.amount / (period.totalDays - i0)) }; }),
  ];
  const allowanceForDay = (d) => baselineDaily + flows.reduce((s, f) => s + (d >= f.i0 ? f.share : 0), 0);
  const dailyNow = allowanceForDay(todayIndex);
  const effectiveLiving = livingPool;

  // разовые с датой в будущем ещё не оплачены: из котла уже вычтены, но деньги пока на счету
  const extrasAhead = (period.extras || []).filter((e) => (e.date || "") > today).reduce((s, e) => s + (parseNum(e.amount) || 0), 0);

  const spentToday = entries.filter((e) => e.date === today).reduce((s, e) => s + e.amount, 0);
  const spentBeforeToday = entries.filter((e) => e.date < today).reduce((s, e) => s + e.amount, 0);
  const totalSpent = spentBeforeToday + spentToday;
  const remainingBudget = livingPool - totalSpent;

  let pastAllowance = 0;
  for (let d = 0; d < completedDays; d++) pastAllowance += allowanceForDay(d);
  const carryIn = pastAllowance - spentBeforeToday - savedSum;
  const todayAllowance = dailyNow + carryIn;
  const leftToday = todayAllowance - spentToday;
  // излишек = накопленный хвост прошедших дней; его можно забрать в копилку без просадки базы
  const surplus = Math.max(0, Math.floor((leftToday - dailyNow) * 100) / 100);
  const carryTomorrow = leftToday;
  const tomorrowAllowance = leftToday + allowanceForDay(Math.min(todayIndex + 1, period.totalDays - 1)); // остаток + завтрашний темп

  let projectedTotal;
  if (completedDays >= 1) { const avg = spentBeforeToday / completedDays; projectedTotal = spentBeforeToday + avg * daysRemaining; }
  else projectedTotal = effectiveLiving;
  const projectedLeftover = effectiveLiving - projectedTotal;

  const ratio = todayAllowance > 0 ? spentToday / todayAllowance : (spentToday > 0 ? 1.2 : 0);
  const status = leftToday < -0.005 || todayAllowance < -0.005 ? "red" : ratio > 1 ? "red" : ratio > 0.75 ? "amber" : "green";
  const endISO = addDays(period.startISO, period.totalDays - 1);

  return { today, todayIndex, daysRemaining, spentToday, totalSpent, remainingBudget, budgetIncome, surplus, savedSum, extrasAhead,
    effectiveLiving, reservedSavings, oneoffSpent: -oneoffSavings, baselineDaily, dailyNow, carryIn, todayAllowance, leftToday, carryTomorrow, tomorrowAllowance,
    projectedTotal, projectedLeftover, ratio, status, endISO };
}
