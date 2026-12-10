//// Helpers shared by the CapFlow scripts.

use aiken/collection/list
use cardano/address.{Credential}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{Transaction}
use contracts_library/smart_wallet/checks.{sum_at_credential}

/// Net quantity of one asset class leaving the wallet in `self`: summed over
/// the NFT-bearing wallet inputs minus summed over the NFT-bearing wallet
/// outputs. UTxOs at the wallet address without the wallet NFT are not
/// wallet funds and are ignored. Negative when the wallet gains the asset.
///
/// `wallet` must be a `Script` credential (the library helper fails
/// otherwise).
pub fn asset_outflow(
  self: Transaction,
  wallet: Credential,
  wallet_token_name: AssetName,
  policy: PolicyId,
  asset: AssetName,
) -> Int {
  let input = sum_at_credential(
    list.map(self.inputs, fn(input) { input.output }),
    wallet,
    wallet_token_name,
  )
  let output = sum_at_credential(self.outputs, wallet, wallet_token_name)
  assets.quantity_of(input, policy, asset) - assets.quantity_of(
    output,
    policy,
    asset,
  )
}
