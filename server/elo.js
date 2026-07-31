'use strict';

/**
 * ELO 积分结算模块（PRD 3.3 节）
 *
 * 期望胜率 Ea = 1 / (1 + 10^((Rb-Ra)/400))
 * K=32，胜 +Δ，负 -Δ，和 ±Δ/2
 */

const K = 32;

/** 期望胜率：A 对 B */
function expectedScore(ra, rb) {
  return 1 / (1 + Math.pow(10, (rb - ra) / 400));
}

/**
 * 结算双方 ELO 变化
 * @param {number} ra 红 A 当前 ELO
 * @param {number} rb 黑 B 当前 ELO
 * @param {'red'|'black'|'draw'} result 胜方
 * @returns {{red:number, black:number}} 新的 ELO 值
 */
function settle(ra, rb, result) {
  const ea = expectedScore(ra, rb);
  const eb = 1 - ea;
  let sa, sb;
  if (result === 'red') { sa = 1; sb = 0; }
  else if (result === 'black') { sa = 0; sb = 1; }
  else { sa = 0.5; sb = 0.5; }
  const newRa = Math.round(ra + K * (sa - ea));
  const newRb = Math.round(rb + K * (sb - eb));
  return { red: newRa, black: newRb, redDelta: newRa - ra, blackDelta: newRb - rb };
}

module.exports = { K, expectedScore, settle };
