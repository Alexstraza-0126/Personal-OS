/** Small, deliberately explicit visual cue matcher; input is discarded at the bridge. */
export function hasCharacterEmpathyCue(message: string): boolean {
  return message.split(/[。！？!?；;\n]/u).some(clause => {
    if (/(?:没有|没什么|不再|并不|不觉得).{0,6}(?:压力|焦虑|混乱|困难)|(?:不|没)累/u.test(clause)) return false;
    return /压力(?:太|很|好|有点)?大|(?:很|好|太|有点)焦虑|忙不过来|不知道(?:该)?怎么安排|安排不过来|太乱了|一团乱|有点混乱|(?:很|太)困难|做不完|来不及|撑不住|(?:好|很|太)累/u.test(clause);
  });
}