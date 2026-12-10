//// `budget_window` logic: cap the wallet's outflow of one asset (the
//// stablecoin) per window of `window` milliseconds. See
//// `spec/PROTOCOL.md` §5.1.

use aiken/crypto.{ScriptHash}
use aiken/interval.{Finite}
use capflow/common.{asset_outflow}
use cardano/address.{Credential}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{Transaction}
use contracts_library/smart_wallet/withdrawal

/// Mutable state kept in the wallet datum's `spenders` map.
/// `window_start` is the upper validity bound of the spend that opened the
/// current window (0 before the first spend); `spent` is the outflow charged
/// to that window so far.
pub type BudgetState {
  window_start: Int,
  spent: Int,
}

/// Script parameters are usable: a positive window and a non-negative cap.
pub fn params_valid(window: Int, cap: Int) -> Bool {
  window > 0 && cap >= 0
}

/// A wallet adding this script must start with no window and nothing spent.
pub fn initial_state_valid(data: Data) -> Bool {
  expect state: BudgetState = data
  state.window_start == 0 && state.spent == 0
}

/// The state after a spend of `outflow` with validity bounds
/// `[lower, upper]`, from state `current`. A new window opens when the
/// current one is over, and it is anchored at `upper`: since the ledger
/// guarantees `lower <= real time <= upper`, two openings are always at
/// least `window` apart in real time, whatever bounds the spender picks.
pub fn next_state(
  current: BudgetState,
  lower: Int,
  upper: Int,
  outflow: Int,
  window: Int,
) -> BudgetState {
  if lower >= current.window_start + window {
    BudgetState { window_start: upper, spent: outflow }
  } else {
    BudgetState {
      window_start: current.window_start,
      spent: current.spent + outflow,
    }
  }
}

/// Validate one `Spend` of the wallet.
///
/// Fails the transaction unless both validity bounds are finite and the
/// wallet input and output both carry an inline datum listing `own_hash`
/// with a `BudgetState`.
pub fn validate_withdraw(
  self: Transaction,
  wallet: Credential,
  wallet_token_name: AssetName,
  own_hash: ScriptHash,
  policy: PolicyId,
  asset: AssetName,
  window: Int,
  cap: Int,
) -> Bool {
  expect Finite(lower) = self.validity_range.lower_bound.bound_type
  expect Finite(upper) = self.validity_range.upper_bound.bound_type
  expect current: BudgetState = withdrawal.own_withdrawal_data_in(
    self,
    wallet,
    wallet_token_name,
    own_hash,
  )
  expect next: BudgetState = withdrawal.own_withdrawal_data(
    self,
    wallet,
    wallet_token_name,
    own_hash,
  )
  let outflow = asset_outflow(self, wallet, wallet_token_name, policy, asset)
  let expected = next_state(current, lower, upper, outflow, window)
  and {
    params_valid(window, cap),
    upper - lower <= window,
    outflow >= 0,
    expected.spent <= cap,
    next == expected,
  }
}
