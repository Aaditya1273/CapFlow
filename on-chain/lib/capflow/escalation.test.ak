use aiken/interval
use capflow/escalation.{params_valid, rule}
use capflow/test_kit.{
  agent, owner, pay, payee_address, usd, usd_name, usd_policy, wallet_credential,
  wallet_input, wallet_output, wallet_token,
}
use cardano/transaction.{Transaction, placeholder}

const threshold = 50

fn zero() -> Data {
  let d: Data = 0
  d
}

/// Pay `amount` out of a wallet holding 1000, signed by `signers`.
fn escalated(amount: Int, signers: List<ByteArray>) -> Bool {
  rule(
    Transaction {
      ..placeholder,
      inputs: [wallet_input(usd(1000), zero())],
      outputs: [
        wallet_output(usd(1000 - amount), zero()),
        pay(payee_address(), usd(amount)),
      ],
      extra_signatories: signers,
      validity_range: interval.between(1, 2),
    },
    wallet_credential(),
    wallet_token,
    usd_policy,
    usd_name,
    threshold,
    [owner],
  )
}

test escalation_params_need_an_owner() {
  !params_valid(threshold, []) && params_valid(threshold, [owner])
}

test escalation_params_reject_negative_threshold() {
  !params_valid(-1, [owner])
}

test escalation_below_threshold_agent_alone_ok() {
  escalated(49, [agent])
}

test escalation_at_threshold_agent_alone_ok() {
  escalated(50, [agent])
}

test escalation_above_threshold_needs_owner() fail {
  escalated(51, [agent])
}

test escalation_above_threshold_with_owner_ok() {
  escalated(500, [agent, owner])
}

test escalation_signer_order_does_not_matter() {
  escalated(500, [owner, agent])
}
