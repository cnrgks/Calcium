'use strict';
// Apply only to the known allocation code. Keep the upstream implementation
// when a future release changes this code and flag it for review.
const changes = [
 {file:'static-net-filtering.js',
  before:`const filterDataGrow = len => {
    if ( len <= filterData.length ) { return; }
    const newLen = roundToFilterDataPageSize(len);
    const newBuf = new Int32Array(newLen);
    newBuf.set(filterData);
    filterData = newBuf;
};
`,
  after:`const filterDataGrow = len => {
    if ( len <= filterData.length ) { return; }
    // Calcium: reserve 25% extra (at most 4 MiB) during list reloads.
    // Growing one page at a time repeatedly copies the entire filter table.
    const reserve = Math.min(filterData.length >>> 2, 1048576);
    const newLen = roundToFilterDataPageSize(Math.max(len, filterData.length + reserve));
    const newBuf = new Int32Array(newLen);
    newBuf.set(filterData);
    filterData = newBuf;
};
`},
 {file:'biditrie.js',
  before:`    growBuf(trieGrow, charGrow) {
        const char0 = Math.max(
            roundToPageSize(this.buf32[TRIE1_SLOT] + trieGrow),
            this.buf32[CHAR0_SLOT]
        );
        const char1 = char0 + this.buf32[CHAR1_SLOT] - this.buf32[CHAR0_SLOT];
        const bufLen = Math.max(
            roundToPageSize(char1 + charGrow),
            this.buf8.length
        );
        if ( bufLen > this.buf8.length ) {
            this.reallocateBuf(bufLen);
        }
`,
  after:`    growBuf(trieGrow, charGrow) {
        // Calcium: leave room for more cells before moving all character data
        // again. shrinkBuf compacts the two regions when optimization ends.
        const reserve = Math.min(this.buf8.length >>> 2, 4 * 1024 * 1024);
        const char0 = Math.max(
            roundToPageSize(this.buf32[TRIE1_SLOT] + trieGrow + (trieGrow ? reserve : 0)),
            this.buf32[CHAR0_SLOT]
        );
        const char1 = char0 + this.buf32[CHAR1_SLOT] - this.buf32[CHAR0_SLOT];
        const bufLen = Math.max(
            roundToPageSize(char1 + charGrow),
            this.buf8.length
        );
        if ( bufLen > this.buf8.length ) {
            this.reallocateBuf(Math.max(bufLen, this.buf8.length + reserve));
        }
`},
];
module.exports = changes;
