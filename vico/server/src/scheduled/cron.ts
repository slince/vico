/**
 * 五段 cron 解析与「下一次触发时间」计算。
 *
 * 只依赖 Intl，不引入第三方 cron 库：
 * - 解析支持 `*`、`?`、单值、区间 `a-b`、区间加步长与逗号列表；
 * - 计算时先把「当前时刻」折算成目标时区的墙上时间，在墙上时间上做纯算术推进，
 *   最后再折回 UTC（目标时区跨 DST 时，用结果时刻的偏移再校正一次）。
 */

/** 解析后的 cron 各字段取值集合（均升序去重） */
export interface CronFields {
  minutes: number[];
  hours: number[];
  daysOfMonth: number[];
  months: number[];
  daysOfWeek: number[];
}

/** 五个字段的取值范围：分钟 / 小时 / 日 / 月 / 星期 */
const FIELD_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12],
  [0, 6],
];

/** 扫描上限：最多往后找一年，避免超长周期（如每年一次）算不出结果 */
const MAX_LOOKAHEAD_DAYS = 400;

/** 时区格式化器缓存，Intl.DateTimeFormat 构造开销较大 */
const formatterCache = new Map<string, Intl.DateTimeFormat>();

/**
 * 取指定时区的格式化器（带缓存）。
 *
 * @param timezone - IANA 时区名
 * @returns 固定按 en-CA + h23 输出的格式化器，便于稳定取各字段
 */
function getFormatter(timezone: string): Intl.DateTimeFormat {
  let fmt = formatterCache.get(timezone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatterCache.set(timezone, fmt);
  }
  return fmt;
}

/** 目标时区下的墙上时间字段 */
export interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

/**
 * 把 UTC 时刻折算成目标时区的墙上时间字段。
 *
 * @param date - 任意时刻
 * @param timezone - IANA 时区名（非法时区抛 RangeError）
 * @returns 墙上时间的年月日时分秒
 */
export function getZonedParts(date: Date, timezone: string): ZonedParts {
  const parts = getFormatter(timezone).formatToParts(date);
  const pick = (type: string): number => {
    const found = parts.find((p) => p.type === type);
    return found ? Number(found.value) : 0;
  };
  return {
    year: pick('year'),
    month: pick('month'),
    day: pick('day'),
    hour: pick('hour') % 24,
    minute: pick('minute'),
    second: pick('second'),
  };
}

/**
 * 计算某时刻在该时区的偏移量（墙上时间 - UTC 时间，单位毫秒）。
 *
 * @param date - 目标时刻
 * @param timezone - IANA 时区名
 * @returns 偏移毫秒数（东八区为 8 * 3600_000）
 */
export function getZoneOffsetMs(date: Date, timezone: string): number {
  const p = getZonedParts(date, timezone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/**
 * 展开单个 cron 字段。
 *
 * @param raw - 原始字段文本，例如 `*`、`0-59/5`、`1-5`、`1,15,30`、`10-20/2`
 * @param min - 该字段下界（含）
 * @param max - 该字段上界（含）
 * @returns 升序去重的取值数组；语法非法时返回 null
 */
function expandField(raw: string, min: number, max: number): number[] | null {
  const text = raw.trim();
  if (!text) return null;
  const out = new Set<number>();

  for (const segment of text.split(',')) {
    const part = segment.trim();
    if (!part) return null;

    // 拆出步长：`*/5`、`1-10/2`、`5/10`
    const slashIndex = part.indexOf('/');
    const body = slashIndex >= 0 ? part.slice(0, slashIndex) : part;
    const stepText = slashIndex >= 0 ? part.slice(slashIndex + 1) : '';
    let step = 1;
    if (slashIndex >= 0) {
      if (!/^\d+$/.test(stepText)) return null;
      step = Number(stepText);
      if (step < 1) return null;
    }

    let from: number;
    let to: number;
    if (body === '*' || body === '?') {
      from = min;
      to = max;
    } else if (body.includes('-')) {
      const [a, b] = body.split('-');
      if (!/^\d+$/.test(a ?? '') || !/^\d+$/.test(b ?? '')) return null;
      from = Number(a);
      to = Number(b);
    } else {
      if (!/^\d+$/.test(body)) return null;
      from = Number(body);
      // `5/10` 表示从 5 开始按步长走到上界
      to = slashIndex >= 0 ? max : from;
    }

    if (from < min || to > max || from > to) return null;
    for (let v = from; v <= to; v += step) out.add(v);
  }

  return out.size > 0 ? [...out].sort((a, b) => a - b) : null;
}

/**
 * 解析五段 cron 表达式。
 *
 * @param expression - cron 文本，例如 `30 9 * * 1-5`
 * @returns 解析结果；段数不对或任一字段非法时返回 null
 */
export function parseCron(expression: string): CronFields | null {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) return null;

  const expanded: number[][] = [];
  for (let i = 0; i < 5; i += 1) {
    const [min, max] = FIELD_RANGES[i]!;
    const values = expandField(fields[i]!, min, max);
    if (!values) return null;
    expanded.push(values);
  }

  // 星期支持 7 表示周日，统一折回 0
  const daysOfWeek = [...new Set(expanded[4]!.map((d) => (d === 7 ? 0 : d)))].sort((a, b) => a - b);

  return {
    minutes: expanded[0]!,
    hours: expanded[1]!,
    daysOfMonth: expanded[2]!,
    months: expanded[3]!,
    daysOfWeek,
  };
}

/**
 * 校验 cron 表达式是否合法。
 *
 * @param expression - 待校验文本
 * @returns 合法返回 true
 */
export function isValidCron(expression: string): boolean {
  return parseCron(expression) !== null;
}

/**
 * 计算下一次触发时刻。
 *
 * @param expression - 五段 cron 表达式
 * @param from - 起始时刻（不含），通常为「当前时间」
 * @param timezone - 触发所用时区，默认 Asia/Shanghai
 * @returns 下一次触发时刻；表达式非法或一年内无匹配时返回 null
 */
export function nextCronRun(
  expression: string,
  from: Date,
  timezone = 'Asia/Shanghai',
): Date | null {
  const fields = parseCron(expression);
  if (!fields) return null;

  const offsetMs = getZoneOffsetMs(from, timezone);
  // 把「实际时刻」平移成「墙上时间」，之后全部用 UTC getter 读写墙上字段
  const wall = new Date(from.getTime() + offsetMs);
  wall.setUTCSeconds(0, 0);
  wall.setUTCMinutes(wall.getUTCMinutes() + 1);

  const minuteSet = new Set(fields.minutes);
  const hourSet = new Set(fields.hours);
  const monthSet = new Set(fields.months);
  const domSet = new Set(fields.daysOfMonth);
  const dowSet = new Set(fields.daysOfWeek);
  // 日与星期都未指定为 `*` 时，cron 语义为「任一匹配即可」
  const domRestricted = domSet.size < 31;
  const dowRestricted = dowSet.size < 7;

  for (let day = 0; day < MAX_LOOKAHEAD_DAYS; day += 1) {
    const month = wall.getUTCMonth() + 1;
    const dayOfMonth = wall.getUTCDate();
    const dayOfWeek = wall.getUTCDay();

    const monthOk = monthSet.has(month);
    const domOk = domSet.has(dayOfMonth);
    const dowOk = dowSet.has(dayOfWeek);
    const dayOk = monthOk && (
      domRestricted && dowRestricted
        ? domOk || dowOk
        : domRestricted
          ? domOk
          : dowRestricted
            ? dowOk
            : true
    );

    if (!dayOk) {
      // 整天不匹配 → 直接跳到次日 00:00
      wall.setUTCDate(dayOfMonth + 1);
      wall.setUTCHours(0, 0, 0, 0);
      continue;
    }

    const hourStart = wall.getUTCHours();
    for (let hour = hourStart; hour < 24; hour += 1) {
      if (!hourSet.has(hour)) continue;
      const minuteStart = hour === hourStart ? wall.getUTCMinutes() : 0;
      for (let minute = minuteStart; minute < 60; minute += 1) {
        if (!minuteSet.has(minute)) continue;
        const wallMs = Date.UTC(
          wall.getUTCFullYear(),
          wall.getUTCMonth(),
          wall.getUTCDate(),
          hour,
          minute,
          0,
        );
        // 先按起始偏移折算；DST 切换导致偏移变化时再校正一次
        let result = new Date(wallMs - offsetMs);
        const actualOffset = getZoneOffsetMs(result, timezone);
        if (actualOffset !== offsetMs) result = new Date(wallMs - actualOffset);
        return result;
      }
    }

    wall.setUTCDate(dayOfMonth + 1);
    wall.setUTCHours(0, 0, 0, 0);
  }

  return null;
}

/** 调度方式枚举（与前端表单一致） */
export type ScheduleType = 'hourly' | 'daily' | 'weekly' | 'custom';

/** 调度配置：不同 type 下生效的字段不同 */
export interface ScheduleConfig {
  /** hourly：允许的分钟 */
  minute?: number;
  /** daily / weekly：小时 */
  hour?: number;
  /** weekly：星期 0-6，0 为周日 */
  weekday?: number;
  /** custom：原始 cron 表达式 */
  cron?: string;
}

/**
 * 把「用户选择的运行时机」折算成 cron 表达式。
 *
 * 统一收敛为 cron，落库后调度只认 cron 一个字段，避免多处解析分支。
 *
 * @param type - 运行时机类型
 * @param config - 该类型对应的配置
 * @returns 五段 cron；配置非法时返回 null
 */
export function scheduleToCron(type: ScheduleType, config: ScheduleConfig): string | null {
  const minute = config.minute;
  const hour = config.hour;

  if (type === 'custom') {
    const cron = (config.cron ?? '').trim().replace(/\s+/g, ' ');
    return isValidCron(cron) ? cron : null;
  }

  if (!Number.isInteger(minute) || minute! < 0 || minute! > 59) return null;

  if (type === 'hourly') return `${minute} * * * *`;

  if (!Number.isInteger(hour) || hour! < 0 || hour! > 23) return null;

  if (type === 'daily') return `${minute} ${hour} * * *`;

  if (type === 'weekly') {
    const weekday = config.weekday;
    if (!Number.isInteger(weekday) || weekday! < 0 || weekday! > 6) return null;
    return `${minute} ${hour} * * ${weekday}`;
  }

  return null;
}
