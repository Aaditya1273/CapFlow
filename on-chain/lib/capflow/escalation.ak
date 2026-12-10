//// `escalation` logic: a spend moving more than `threshold` units of the
//// stablecoin out of the wallet needs a signature from one of the owner
//// keys, on top of the agent's. See `spec/PROTOCOL.md` §5.2.

use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use capflow/common.{asset_outflow}
use cardano/address.{Credential}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{Transaction}

/// A usable configuration: a non-negative threshold and at least one owner.
pub fn params_valid(threshold: Int, owners: List<VerificationKeyHash>) -> Bool {
  threshold >= 0 && !list.is_empty(owners)
}

/// Small spends pass on the agent's signature alone; larger ones need an
/// owner signature as well.
pub fn rule(
  self: Transaction,
  wallet: Credential,
  wallet_token_name: AssetName,
  policy: PolicyId,
  asset: AssetName,
  threshold: Int,
  owners: List<VerificationKeyHash>,
) -> Bool {
  asset_outflow(self, wallet, wallet_token_name, policy, asset) <= threshold || list.any(
    owners,
    fn(owner) { list.has(self.extra_signatories, owner) },
  )
}
