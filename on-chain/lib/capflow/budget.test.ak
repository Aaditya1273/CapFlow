use aiken/fuzz
use aiken/interval.{Interval}
use capflow/budget.{
  BudgetState, initial_state_valid, next_state, params_valid, validate_withdraw,
}
use capflow/test_kit.{
  decoy_output, input_at, other_policy, own_hash, pay, payee_address, usd,
  usd_name, usd_policy, wallet_credential, wallet_input, wallet_output,
  wallet_token,
}
use cardano/assets.{Assets}
use cardano/transaction.{Output, Transaction, placeholder}

const window = 1_000

const cap = 100

fn state(window_start: Int, spent: Int) -> Data {
  let s: Data = BudgetState { window_start, spent }
  s
}

/// A spend moving the wallet from `before` to `after` (plus any `extra`
/// outputs), valid in `range`, from state `current` to state `next`.
fn spend(
  before: Assets,
  after: Assets,
  extra: List<Output>,
  range: Interval,
  current: Data,
  next: Data,
) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [wallet_input(before, current)],
    outputs: [wallet_output(after, next), ..extra],
    validity_range: range,
  }
}

fn check(tx: Transaction) -> Bool {
  validate_withdraw(
    tx,
    wallet_credential(),
    wallet_token,
    own_hash,
    usd_policy,
    usd_name,
    window,
    cap,
  )
}

/// Pay `amount` from a wallet holding 1000 with bounds `[lower, upper]`.
fn pay_usd(
  amount: Int,
  lower: Int,
  upper: Int,
  current: Data,
  next: Data,
) -> Bool {
  check(
    spend(
      usd(1000),
      usd(1000 - amount),
      [pay(payee_address(), usd(amount))],
      interval.between(lower, upper),
      current,
      next,
    ),
  )
}

// ------------------------------------------------------------ params & init

test budget_params_reject_zero_window() {
  !params_valid(0, cap)
}

test budget_params_reject_negative_cap() {
  !params_valid(window, -1)
}

test budget_initial_state_must_be_zero() {
  initial_state_valid(state(0, 0)) && !initial_state_valid(state(0, 1)) && !initial_state_valid(
    state(5, 0),
  )
}

// ----------------------------------------------------------------- happy path

test budget_first_spend_opens_window() {
  // Window opens at the upper bound, not the lower bound.
  pay_usd(40, 5_000, 5_500, state(0, 0), state(5_500, 40))
}

test budget_accumulates_within_window() {
  pay_usd(30, 5_600, 5_700, state(5_500, 40), state(5_500, 70))
}

test budget_at_cap_ok() {
  pay_usd(60, 5_600, 5_700, state(5_500, 40), state(5_500, 100))
}

test budget_rollover_resets() {
  // lower >= window_start + window: the old window is over.
  pay_usd(90, 6_500, 6_600, state(5_500, 100), state(6_600, 90))
}

// ---------------------------------------------------------- threats T1 - T7

test budget_over_cap_fails() fail {
  pay_usd(101, 5_000, 5_100, state(0, 0), state(5_100, 101))
}

test budget_over_cap_after_accumulation_fails() fail {
  pay_usd(61, 5_600, 5_700, state(5_500, 40), state(5_500, 101))
}

test budget_backdated_lower_cannot_reset() fail {
  // The window opened at 20_000 (an upper bound, so real time was <= 20_000
  // then). A lower bound below 21_000 cannot open a new window, even though
  // it is "a window after" some earlier time the spender might claim.
  pay_usd(50, 20_500, 21_000, state(20_000, 100), state(21_000, 50))
}

test budget_backdated_lower_is_charged_to_current_window() fail {
  // Same spend charged honestly to the full current window: over cap.
  pay_usd(50, 20_500, 21_000, state(20_000, 100), state(20_000, 150))
}

test budget_infinite_lower_fails() fail {
  check(
    spend(
      usd(1000),
      usd(990),
      [pay(payee_address(), usd(10))],
      interval.before(5_000),
      state(0, 0),
      state(5_000, 10),
    ),
  )
}

test budget_infinite_upper_fails() fail {
  check(
    spend(
      usd(1000),
      usd(990),
      [pay(payee_address(), usd(10))],
      interval.after(5_000),
      state(0, 0),
      state(5_000, 10),
    ),
  )
}

test budget_range_longer_than_window_fails() fail {
  // A long range would let `upper` (the next anchor) sit far from real time.
  pay_usd(10, 5_000, 6_001, state(0, 0), state(6_001, 10))
}

test budget_state_rewrite_fails() fail {
  // Agent tries to zero its own counter within the window.
  pay_usd(10, 5_600, 5_700, state(5_500, 90), state(5_500, 0))
}

test budget_window_start_rewrite_fails() fail {
  // Agent tries to move the window start back so the next spend resets early.
  pay_usd(10, 5_600, 5_700, state(5_500, 90), state(0, 100))
}

test budget_counts_only_configured_asset() {
  // Another token leaving does not consume the stablecoin budget (the
  // asset allow-list rejects it separately).
  let other = assets.from_asset(other_policy, "X", 500)
  check(
    spend(
      assets.merge(usd(1000), other),
      usd(1000),
      [pay(payee_address(), other)],
      interval.between(5_600, 5_700),
      state(5_500, 100),
      state(5_500, 100),
    ),
  )
}

test budget_ignores_decoy_wallet_output() fail {
  // 500 leaves to a payee; the spender adds an NFT-less output at the wallet
  // address holding 500 of its own, hoping it counts as wallet funds.
  check(
    spend(
      usd(1000),
      usd(500),
      [pay(payee_address(), usd(500)), decoy_output(usd(500))],
      interval.between(5_600, 5_700),
      state(5_500, 0),
      state(5_500, 0),
    ),
  )
}

test budget_ignores_decoy_wallet_input() {
  // An NFT-less input at the wallet address is not wallet funds, so moving
  // it is not charged.
  check(
    Transaction {
      ..placeholder,
      inputs: [
        wallet_input(usd(1000), state(5_500, 0)),
        input_at(1, decoy_output(usd(700))),
      ],
      outputs: [
        wallet_output(usd(1000), state(5_500, 0)),
        pay(payee_address(), usd(700)),
      ],
      validity_range: interval.between(5_600, 5_700),
    },
  )
}

// ------------------------------------------------------------- properties

test prop_budget_accepts_iff_within_cap(
  (spent, outflow) via fuzz.tuple(
    fuzz.int_between(0, 100),
    fuzz.int_between(0, 200),
  ),
) {
  let accepted = pay_usd(
    outflow,
    5_600,
    5_700,
    state(5_500, spent),
    state(5_500, spent + outflow),
  )
  accepted == ( spent + outflow <= cap )
}

test prop_budget_resets_are_a_window_apart(
  (lower, len) via fuzz.tuple(
    fuzz.int_between(1_000, 100_000),
    fuzz.int_between(0, 1_000),
  ),
) {
  // After a reset anchored at `upper`, any later spend whose own range
  // contains a real time t < upper + window cannot reset again. Real
  // timestamps are far above `window`, so the first spend always opens one.
  let upper = lower + len
  let opened = next_state(
    BudgetState { window_start: 0, spent: 0 },
    lower,
    upper,
    1,
    window,
  )
  let later_lower = upper + window - 1
  let again = next_state(opened, later_lower, later_lower + 1, 1, window)
  opened.window_start == upper && again.window_start == upper && again.spent == 2
}
