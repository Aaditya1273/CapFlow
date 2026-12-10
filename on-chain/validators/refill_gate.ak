//// `refill_gate`: the beneficiary credential of CapFlow allowance streams.
//// A stream claim runs this script as a withdraw-0; it approves only if the
//// claimed stablecoin goes into the wallet in the same transaction. Logic in
//// `lib/capflow/refill.ak`.

use aiken/crypto.{ScriptHash}
use capflow/refill.{validate_withdraw}
use cardano/address.{Credential, Script}
use cardano/assets.{AssetName, PolicyId}
use cardano/certificate.{Certificate}
use cardano/transaction.{Transaction}
use contracts_library/withdraw_zero

validator refill_gate(
  wallet: Credential,
  wallet_token_name: AssetName,
  vesting: ScriptHash,
  policy: PolicyId,
  asset: AssetName,
) {
  // Registration only: refusing deregistration means nobody can unregister
  // the gate and so block every later refill.
  publish(_redeemer: Data, certificate: Certificate, _self: Transaction) {
    withdraw_zero.accept_registration(certificate)
  }

  withdraw(_redeemer: Data, account: Credential, self: Transaction) {
    expect Script(own_hash) = account
    validate_withdraw(
      self,
      own_hash,
      wallet,
      wallet_token_name,
      vesting,
      policy,
      asset,
    )
  }

  else(_) {
    fail
  }
}
