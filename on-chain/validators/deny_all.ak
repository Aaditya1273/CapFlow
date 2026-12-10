//// `deny_all` spender: the freeze switch. While the owner keeps it in the
//// wallet's `spenders` map, every `Spend` fails, because the wallet requires
//// each spender to run and approve. Adding it (freeze) and removing it
//// (unfreeze) are ordinary admin `UpdatePermissions`.

use cardano/address.{Credential, Script}
use cardano/assets.{AssetName}
use cardano/certificate.{Certificate}
use cardano/transaction.{Transaction}
use contracts_library/smart_wallet/withdrawal

validator deny_all(wallet: Credential, wallet_token_name: AssetName) {
  publish(_redeemer: Data, certificate: Certificate, self: Transaction) {
    withdrawal.reference_publish(
      certificate,
      self,
      wallet,
      wallet_token_name,
      withdrawal.Spender,
      withdrawal.stateless_data_valid,
    )
  }

  withdraw(_redeemer: Data, _account: Credential, _self: Transaction) {
    False
  }

  else(_) {
    fail
  }
}

test deny_all_rejects_withdraw() fail {
  deny_all.withdraw(
    Script(#"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"),
    "wallet",
    Void,
    Script(#"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"),
    transaction.placeholder,
  )
}
