use super::*;

// ------------------------------------------------------------------------------------------------
// The line diff: one function counts (the list) and draws (the file).

fn split_lines(s: &str) -> Vec<&str> {
    if s.is_empty() {
        return vec![];
    }
    let t = s.strip_suffix('\n').unwrap_or(s);
    t.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l)).collect()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Op {
    Eq,
    Del,
    Ins,
}

/// Myers' O(ND) diff of two line lists (common head and tail trimmed first). A middle that needs
/// more than `MAX_D` edits is all removed, then all added.
pub fn diff_ops(a: &[&str], b: &[&str]) -> Vec<Op> {
    let mut head = 0;
    while head < a.len() && head < b.len() && a[head] == b[head] {
        head += 1;
    }
    let mut tail = 0;
    while tail < a.len() - head && tail < b.len() - head && a[a.len() - 1 - tail] == b[b.len() - 1 - tail] {
        tail += 1;
    }
    let am = &a[head..a.len() - tail];
    let bm = &b[head..b.len() - tail];
    let mut ops = vec![Op::Eq; head];
    ops.extend(myers_middle(am, bm));
    ops.extend(std::iter::repeat(Op::Eq).take(tail));
    ops
}

fn myers_middle(a: &[&str], b: &[&str]) -> Vec<Op> {
    let (n, m) = (a.len() as i64, b.len() as i64);
    let all = || {
        let mut v = vec![Op::Del; a.len()];
        v.extend(std::iter::repeat(Op::Ins).take(b.len()));
        v
    };
    if n == 0 || m == 0 {
        return all();
    }
    let max = (n + m).min(MAX_D as i64);
    let off = max + 1;
    let mut v = vec![0i64; (2 * max + 3) as usize];
    // trace[d] = V before step d, for k in [-d-1, d+1]
    let mut trace: Vec<Vec<i64>> = Vec::new();
    let mut found: Option<i64> = None;
    'outer: for d in 0..=max {
        trace.push(v[(off - d - 1) as usize..=(off + d + 1) as usize].to_vec());
        let mut k = -d;
        while k <= d {
            let idx = (k + off) as usize;
            let mut x = if k == -d || (k != d && v[idx - 1] < v[idx + 1]) {
                v[idx + 1]
            } else {
                v[idx - 1] + 1
            };
            let mut y = x - k;
            while x < n && y < m && a[x as usize] == b[y as usize] {
                x += 1;
                y += 1;
            }
            v[idx] = x;
            if x >= n && y >= m {
                found = Some(d);
                break 'outer;
            }
            k += 2;
        }
    }
    let Some(dmax) = found else {
        return all();
    };
    let mut ops = Vec::new();
    let (mut x, mut y) = (n, m);
    for d in (0..=dmax).rev() {
        let vp = &trace[d as usize];
        let get = |k: i64| vp[(k + d + 1) as usize];
        let k = x - y;
        let prev_k = if k == -d || (k != d && get(k - 1) < get(k + 1)) {
            k + 1
        } else {
            k - 1
        };
        let prev_x = get(prev_k);
        let prev_y = prev_x - prev_k;
        while x > prev_x && y > prev_y {
            ops.push(Op::Eq);
            x -= 1;
            y -= 1;
        }
        if d > 0 {
            if x == prev_x {
                ops.push(Op::Ins);
            } else {
                ops.push(Op::Del);
            }
        }
        x = prev_x;
        y = prev_y;
    }
    ops.reverse();
    ops
}

/// (added, removed) lines between two texts - the counts of `diff_ops`.
pub fn line_counts(before: &str, after: &str) -> (u32, u32) {
    let ops = diff_ops(&split_lines(before), &split_lines(after));
    let added = ops.iter().filter(|o| **o == Op::Ins).count() as u32;
    let removed = ops.iter().filter(|o| **o == Op::Del).count() as u32;
    (added, removed)
}

/// Hunks with `CONTEXT` lines around the changes, numbered, capped at `MAX_ROWS` rows.
pub fn hunks(before: &str, after: &str) -> (Vec<Vec<DiffRow>>, u32) {
    let a = split_lines(before);
    let b = split_lines(after);
    let ops = diff_ops(&a, &b);
    // number every row once
    let mut rows: Vec<(Op, Option<u32>, Option<u32>, &str)> = Vec::with_capacity(ops.len());
    let (mut i, mut j) = (0usize, 0usize);
    for op in &ops {
        match op {
            Op::Eq => {
                rows.push((Op::Eq, Some(i as u32 + 1), Some(j as u32 + 1), a[i]));
                i += 1;
                j += 1;
            }
            Op::Del => {
                rows.push((Op::Del, Some(i as u32 + 1), None, a[i]));
                i += 1;
            }
            Op::Ins => {
                rows.push((Op::Ins, None, Some(j as u32 + 1), b[j]));
                j += 1;
            }
        }
    }
    // windows around the changes, merged when they touch
    let mut windows: Vec<(usize, usize)> = Vec::new();
    for (idx, r) in rows.iter().enumerate() {
        if r.0 == Op::Eq {
            continue;
        }
        let s = idx.saturating_sub(CONTEXT);
        let e = (idx + CONTEXT + 1).min(rows.len());
        match windows.last_mut() {
            Some(w) if s <= w.1 => w.1 = w.1.max(e),
            _ => windows.push((s, e)),
        }
    }
    let mut out = Vec::new();
    let mut sent = 0usize;
    let mut more = 0usize;
    for (s, e) in windows {
        if sent >= MAX_ROWS {
            more += e - s;
            continue;
        }
        let take = (e - s).min(MAX_ROWS - sent);
        more += (e - s) - take;
        sent += take;
        out.push(
            rows[s..s + take]
                .iter()
                .map(|(op, o, n, text)| DiffRow {
                    t: match op {
                        Op::Eq => "ctx",
                        Op::Del => "del",
                        Op::Ins => "add",
                    },
                    old: *o,
                    new: *n,
                    text: (*text).to_string(),
                })
                .collect(),
        );
    }
    (out, more as u32)
}
