//// `budget_window` spender: caps the wallet's stablecoin outflow to `cap`
//// per `window` milliseconds. Logic and state type in
//// `lib/capflow/budget.ak`.

use capflow/budget.{initial_state_valid, params_valid, validate_withdraw}
use cardano/address.{Credential, Script}
use cardano/assets.{AssetName, PolicyId}
use cardano/certificate.{Certificate}
use cardano/transaction.{Transaction}
use contracts_library/smart_wallet/withdrawal

validator budget_window(
  wallet: Credential,
  wallet_token_name: AssetName,
  policy: PolicyId,
  asset: AssetName,
  window: Int,
  cap: Int,
) {
  publish(_redeemer: Data, certificate: Certificate, self: Transaction) {
    withdrawal.reference_publish(
      certificate,
      self,
      wallet,
      wallet_token_name,
      withdrawal.Spender,
      fn(d) { params_valid(window, cap) && initial_state_valid(d) },
    )
  }

  withdraw(_redeemer: Data, account: Credential, self: Transaction) {
    expect Script(own_hash) = account
    validate_withdraw(
      self,
      wallet,
      wallet_token_name,
      own_hash,
      policy,
      asset,
      window,
      cap,
    )
  }

  else(_) {
    fail
  }
}
