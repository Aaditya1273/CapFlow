//// `escalation` spender: above `threshold` units of the stablecoin in one
//// spend, one of `owners` must sign too. Logic in `lib/capflow/escalation.ak`.

use aiken/crypto.{VerificationKeyHash}
use capflow/escalation as escalation_logic
use cardano/address.{Credential, Script}
use cardano/assets.{AssetName, PolicyId}
use cardano/certificate.{Certificate}
use cardano/transaction.{Transaction}
use contracts_library/smart_wallet/withdrawal

validator escalation(
  wallet: Credential,
  wallet_token_name: AssetName,
  policy: PolicyId,
  asset: AssetName,
  threshold: Int,
  owners: List<VerificationKeyHash>,
) {
  publish(_redeemer: Data, certificate: Certificate, self: Transaction) {
    withdrawal.reference_publish(
      certificate,
      self,
      wallet,
      wallet_token_name,
      withdrawal.Spender,
      fn(d) {
        escalation_logic.params_valid(threshold, owners) && withdrawal.stateless_data_valid(
          d,
        )
      },
    )
  }

  withdraw(_redeemer: Data, account: Credential, self: Transaction) {
    expect Script(own_hash) = account
    withdrawal.reference_withdraw(
      self,
      wallet,
      wallet_token_name,
      own_hash,
      withdrawal.Spender,
      fn(tx) {
        escalation_logic.rule(
          tx,
          wallet,
          wallet_token_name,
          policy,
          asset,
          threshold,
          owners,
        )
      },
    )
  }

  else(_) {
    fail
  }
}
